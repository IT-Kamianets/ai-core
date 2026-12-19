import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createAgent, defineTool, defineProvider, packageName } from '../dist/index.js';
import { scriptedProvider, textStep, toolStep } from '../dist/testing.js';
import { assertSchema, collect } from './helpers.js';

const readTool = defineTool({
	name: 'notes.read',
	description: 'Reads a note.',
	input: { type: 'object', properties: { id: { type: 'string' } }, required: ['id'], additionalProperties: false },
	access: ['read'],
	run: ({ id }) => `note ${id}: buy milk`,
});

let deleted = [];
const deleteTool = defineTool({
	name: 'notes.delete',
	description: 'Deletes a note.',
	input: { type: 'object', properties: { id: { type: 'string' } }, required: ['id'] },
	access: ['delete'],
	summary: ({ id }) => `Delete note ${id}.`,
	run: ({ id }) => {
		deleted.push(id);
		return `deleted ${id}`;
	},
});

const agentWith = (steps, extra = {}) => {
	deleted = [];
	const provider = scriptedProvider(steps);
	return { provider, agent: createAgent({ name: 'test-agent', provider, tools: [readTool, deleteTool], ...extra }) };
};

test('the entry point exports the package name', () => assert.equal(packageName, '@wawjs/ai-core'));

test('a text answer streams text and ends', async () => {
	const { agent, provider } = agentWith([textStep('Hello there, how can I help?')]);
	const session = await agent.createSession();
	const { types, events, session: after } = await collect(agent.send(session, 'hi'));
	assert.deepEqual(types.filter((t, i) => t !== types[i - 1]), ['message_start', 'text', 'done']);
	assert.equal(events.filter((e) => e.type === 'text').map((e) => e.delta).join(''), 'Hello there, how can I help?');
	assert.equal(events.at(-1).stopReason, 'end');
	assert.deepEqual(after.messages.map((m) => m.role), ['user', 'assistant']);
	assert.equal(after.title, 'hi');
	assert.equal(provider.requests.length, 1);
	assert.match(provider.requests[0].system, /You are test-agent/);
	assert.deepEqual(provider.requests[0].tools.map((t) => t.name), ['notes.read', 'notes.delete']);
});

test('a read tool runs without asking and its result goes back to the model', async () => {
	const { agent, provider } = agentWith([toolStep('notes.read', { id: '7' }, 'c_1'), textStep('Your note says buy milk.')]);
	const result = await agent.run('what is in note 7?');
	assert.equal(result.text, 'Your note says buy milk.');
	assert.equal(result.stopReason, 'end');
	const call = result.events.find((e) => e.type === 'tool_call');
	assert.equal(call.needsApproval, false);
	const toolResult = result.events.find((e) => e.type === 'tool_result');
	assert.deepEqual([toolResult.output, toolResult.isError], ['note 7: buy milk', false]);
	assert.deepEqual(result.session.messages.map((m) => m.role), ['user', 'assistant', 'tool', 'assistant']);
	const second = provider.requests[1].messages;
	assert.equal(second.at(-1).content[0].type, 'tool_result');
	assert.equal(second.at(-1).content[0].callId, 'c_1');
});

test('a delete tool asks for approval and runs when approved', async () => {
	const { agent } = agentWith([toolStep('notes.delete', { id: '7' }), textStep('Deleted.')]);
	const asked = [];
	const result = await agent.run('delete note 7', { approve: async (r) => (asked.push(r), { approved: true }) });
	assert.deepEqual(deleted, ['7']);
	assert.equal(asked.length, 1);
	assert.deepEqual([asked[0].summary, asked[0].access], ['Delete note 7.', ['delete']]);
	assert.equal(result.events.find((e) => e.type === 'tool_call').needsApproval, true);
	assert.ok(result.events.some((e) => e.type === 'approval_request'));
});

test('a denied tool does not run and the model is told why', async () => {
	const { agent, provider } = agentWith([toolStep('notes.delete', { id: '7' }), textStep('OK, kept.')]);
	await agent.run('delete note 7', { approve: async () => ({ approved: false, reason: 'keep it' }) });
	assert.deepEqual(deleted, []);
	const result = provider.requests[1].messages.at(-1).content[0];
	assert.equal(result.isError, true);
	assert.match(result.output, /denied notes\.delete: keep it/);
});

test('without an approver, tools that need approval are refused', async () => {
	const { agent } = agentWith([toolStep('notes.delete', { id: '7' }), textStep('Could not.')]);
	const result = await agent.run('delete note 7');
	assert.deepEqual(deleted, []);
	assert.match(result.events.find((e) => e.type === 'tool_result').output, /nobody is there to approve/);
});

test('remember approves the same tool for the rest of the session', async () => {
	const { agent } = agentWith([toolStep('notes.delete', { id: '1' }), textStep('one'), toolStep('notes.delete', { id: '2' }), textStep('two')]);
	let asked = 0;
	const approve = async () => (asked++, { approved: true, remember: true });
	const session = await agent.createSession();
	await collect(agent.send(session, 'delete 1', { approve }));
	const second = await collect(agent.send(session.id, 'delete 2', { approve }));
	assert.equal(asked, 1);
	assert.deepEqual(deleted, ['1', '2']);
	assert.equal(second.events.find((e) => e.type === 'tool_call').needsApproval, false);
});

test('policy: deny refuses, autoApprove and trustedTools skip the question', async () => {
	let a = agentWith([toolStep('notes.delete', { id: '1' }), textStep('no')], { permissions: { deny: ['delete'] } });
	let r = await a.agent.run('x', { approve: async () => ({ approved: true }) });
	assert.match(r.events.find((e) => e.type === 'tool_result').output, /not allowed/);
	assert.deepEqual(deleted, []);

	a = agentWith([toolStep('notes.delete', { id: '1' }), textStep('ok')], { permissions: { trustedTools: ['notes.delete'] } });
	r = await a.agent.run('x');
	assert.deepEqual(deleted, ['1']);
	assert.equal(r.events.some((e) => e.type === 'approval_request'), false);
});

test('invalid input and unknown tools come back to the model as errors', async () => {
	const { agent, provider } = agentWith([
		[{ type: 'tool_call', callId: 'c_a', tool: 'notes.read', input: { id: 7 } }],
		[{ type: 'tool_call', callId: 'c_b', tool: 'notes.burn', input: {} }],
		textStep('Sorry.'),
	]);
	const result = await agent.run('x');
	const results = result.events.filter((e) => e.type === 'tool_result');
	assert.match(results[0].output, /input\.id must be string/);
	assert.match(results[1].output, /no tool named notes\.burn/);
	assert.ok(results.every((r) => r.isError));
	assert.equal(provider.requests.length, 3);
});

test('a throwing tool is reported, not fatal', async () => {
	const boom = defineTool({ name: 'boom', description: 'Fails.', input: { type: 'object' }, access: ['read'], run: () => { throw new Error('kaput'); } });
	const provider = scriptedProvider([toolStep('boom', {}), textStep('It failed.')]);
	const result = await createAgent({ name: 'a', provider, tools: [boom] }).run('x');
	assert.match(result.events.find((e) => e.type === 'tool_result').output, /boom failed: kaput/);
	assert.equal(result.stopReason, 'end');
});

test('several tool calls in one answer all run, in order', async () => {
	const { agent } = agentWith([[...toolStep('notes.read', { id: '1' }, 'c_1'), ...toolStep('notes.read', { id: '2' }, 'c_2')], textStep('Both.')]);
	const result = await agent.run('read 1 and 2');
	assert.deepEqual(result.events.filter((e) => e.type === 'tool_result').map((e) => e.callId), ['c_1', 'c_2']);
	assert.equal(result.session.messages[2].content.length, 2);
});

test('a provider error ends the turn with error and done', async () => {
	const { agent } = agentWith([new Error('model is down')]);
	const result = await agent.run('x');
	assert.deepEqual(result.events.slice(-2).map((e) => e.type), ['error', 'done']);
	assert.equal(result.events.at(-2).code, 'provider_error');
	assert.equal(result.stopReason, 'error');
});

test('the turn stops after maxSteps model calls', async () => {
	const loop = () => toolStep('notes.read', { id: '1' });
	const { agent, provider } = agentWith([loop, loop, loop, loop, loop], { maxSteps: 3 });
	const result = await agent.run('x');
	assert.equal(result.stopReason, 'max_steps');
	assert.equal(provider.requests.length, 3);
});

test('aborting the signal cancels the turn', async () => {
	const controller = new AbortController();
	const slow = defineProvider({
		name: 'slow',
		model: 'slow',
		async *chat({ signal }) {
			yield { type: 'text', delta: 'Thinking' };
			controller.abort();
			await new Promise((r) => setTimeout(r, 5));
			if (!signal.aborted) yield { type: 'text', delta: ' more' };
		},
	});
	const agent = createAgent({ name: 'a', provider: slow });
	const result = await agent.run('x', { signal: controller.signal });
	assert.equal(result.stopReason, 'cancelled');
});

test('usage from the provider is summed into done', async () => {
	const { agent } = agentWith([
		[...toolStep('notes.read', { id: '1' }), { type: 'usage', inputTokens: 10, outputTokens: 2 }],
		[...textStep('ok'), { type: 'usage', inputTokens: 15, outputTokens: 3 }],
	]);
	const result = await agent.run('x');
	assert.deepEqual(result.events.at(-1).usage, { inputTokens: 25, outputTokens: 5 });
});

test('a session runs one turn at a time', async () => {
	const { agent } = agentWith([textStep('one'), textStep('two')]);
	const session = await agent.createSession();
	const first = agent.send(session, 'a');
	await first.next();
	await assert.rejects(agent.send(session.id, 'b').next(), /already running/);
	while (!(await first.next()).done);
	const second = await collect(agent.send(session.id, 'c'));
	assert.equal(second.events.at(-1).stopReason, 'end', 'the session is free again after the turn');
});

test('info and sessions match the API schema', async () => {
	const { agent } = agentWith([textStep('ok')]);
	const info = await agent.info();
	assertSchema('agentInfo', info);
	assert.deepEqual(info.tools.map((t) => t.name), ['notes.read', 'notes.delete']);
	await agent.run('first');
	const list = await agent.sessions.list();
	assertSchema('sessionList', { schemaVersion: info.schemaVersion, sessions: list });
	assert.equal(list[0].messageCount, 2);
});

test('createAgent rejects bad options', () => {
	const provider = scriptedProvider([]);
	assert.throws(() => createAgent({ name: '', provider }), /name is required/);
	assert.throws(() => createAgent({ name: 'a', provider: { chat() {} } }), /defineProvider/);
	assert.throws(() => createAgent({ name: 'a', provider, tools: [{ name: 'x' }] }), /defineTool/);
	assert.throws(() => createAgent({ name: 'a', provider, tools: [readTool, readTool] }), /two tools/);
});

test('a tool gets the approver of the turn for work of its own', async () => {
	const seen = [];
	const tool = defineTool({
		name: 'work.delegate',
		description: 'Runs work that asks on its own.',
		input: { type: 'object', properties: {} },
		access: ['read'],
		run: async (_input, context) => {
			seen.push(typeof context.approve);
			if (!context.approve) return 'no approver';
			const decision = await context.approve({ sessionId: context.sessionId, callId: 'inner', tool: 'inner.write', input: {}, access: ['write'], summary: 'Inner write.' });
			return decision.approved ? 'inner approved' : 'inner denied';
		},
	});
	const provider = scriptedProvider([toolStep('work.delegate', {}), textStep('done'), toolStep('work.delegate', {}), textStep('done')]);
	const agent = createAgent({ name: 'test', provider, tools: [tool] });
	const asked = [];
	const first = await agent.run('go', { approve: async (r) => (asked.push(r.summary), { approved: true }) });
	assert.equal(first.events.find((e) => e.type === 'tool_result').output, 'inner approved');
	assert.deepEqual(asked, ['Inner write.']);
	// Apps see the nested request as an approval_request event, before the tool result.
	const types = first.events.map((e) => e.type);
	const nested = first.events.find((e) => e.type === 'approval_request');
	assert.deepEqual([nested.tool, nested.callId, nested.summary], ['inner.write', 'inner', 'Inner write.']);
	assert.ok(types.indexOf('approval_request') < types.indexOf('tool_result'));
	for (const e of first.events) assertSchema('event', e);
	const second = await agent.run('go');
	assert.equal(second.events.find((e) => e.type === 'tool_result').output, 'no approver');
	assert.deepEqual(seen, ['function', 'undefined']);
});
