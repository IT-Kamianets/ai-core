import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { createAgent, defineTool, mcpTools, mcpToolName, accessFromAnnotations, resultText } from '../dist/index.js';
import { scriptedProvider, textStep, toolStep } from '../dist/testing.js';
import { assertSchema } from './helpers.js';

const fixture = fileURLToPath(new URL('./fixtures/mcp-server.mjs', import.meta.url));

test('mcpToolName, accessFromAnnotations and resultText', () => {
	assert.equal(mcpToolName('unity', 'readNote'), 'unity.read_note');
	assert.equal(mcpToolName('Unity Editor', 'fetch-page'), 'unity_editor.fetch-page');
	assert.equal(mcpToolName('x', '3d.scene/read'), 'x.d_scene_read');
	assert.deepEqual(accessFromAnnotations({ name: 'a', annotations: { readOnlyHint: true } }), ['read']);
	assert.deepEqual(accessFromAnnotations({ name: 'a', annotations: { destructiveHint: true, openWorldHint: true } }), ['delete', 'network']);
	assert.deepEqual(accessFromAnnotations({ name: 'a' }), ['write']);
	assert.equal(resultText({ content: [{ type: 'text', text: 'a' }, { type: 'image', mimeType: 'image/png' }] }), 'a\n[image: image/png]');
	assert.deepEqual(resultText({ content: [], structuredContent: { n: 1 }, isError: true }), { output: '{"n":1}', isError: true });
});

test('mcpTools connects over stdio and an agent uses the tools', async () => {
	const tools = await mcpTools({ name: 'notes', command: process.execPath, args: [fixture] });
	try {
		assert.deepEqual(
			tools.map((t) => [t.name, t.access]),
			[
				['notes.read_note', ['read']],
				['notes.delete_note', ['delete']],
				['notes.fetch-page', ['write', 'network']],
			],
		);
		assert.equal(tools[0].input.type, 'object');
		const long = `${'x'.repeat(300)}END`;
		assert.equal(tools[1].summary({ id: long }), `notes: delete_note {"id":"${long}"}`, 'the approval shows the whole input');
		assert.deepEqual(tools[0].input.required, ['id']);
		const provider = scriptedProvider([toolStep('notes.read_note', { id: '7' }), toolStep('notes.delete_note', { id: '9' }), textStep('Done.')]);
		const agent = createAgent({ name: 'a', provider, tools: [...tools] });
		const result = await agent.run('x', { approve: async () => ({ approved: true }) });
		const results = result.events.filter((e) => e.type === 'tool_result');
		assert.deepEqual([results[0].output, results[0].isError], ['note 7: buy milk', false]);
		assert.deepEqual([results[1].output, results[1].isError], ['no note 9', true]);
	} finally {
		await tools.close();
	}
	const some = await mcpTools({ name: 'n', command: process.execPath, args: [fixture], include: ['readNote'], access: ['read'] });
	try {
		assert.deepEqual(
			some.map((t) => t.name),
			['n.read_note'],
		);
	} finally {
		await some.close();
	}
	await assert.rejects(mcpTools({ name: 'x' }), /either command or url/);
});

/** Reads an SSE response; calls onEvent for each event. */
async function readStream(response, onEvent) {
	const events = [];
	const decoder = new TextDecoder();
	let buffer = '';
	for await (const chunk of response.body) {
		buffer += decoder.decode(chunk, { stream: true });
		let end;
		while ((end = buffer.indexOf('\n\n')) >= 0) {
			const block = buffer.slice(0, end);
			buffer = buffer.slice(end + 2);
			const data = block
				.split('\n')
				.filter((l) => l.startsWith('data: '))
				.map((l) => l.slice(6))
				.join('');
			if (!data) continue;
			const event = JSON.parse(data);
			assertSchema('event', event);
			events.push(event);
			await onEvent?.(event);
		}
	}
	return events;
}

test('serve: the HTTP API runs turns, asks the app for approval, and refuses bad requests', async () => {
	let deleted = 0;
	const del = defineTool({
		name: 'notes.delete',
		description: 'Deletes.',
		input: { type: 'object', properties: { id: { type: 'string' } } },
		access: ['delete'],
		summary: ({ id }) => `Delete note ${id}.`,
		run: () => (deleted++, 'deleted'),
	});
	const provider = scriptedProvider([toolStep('notes.delete', { id: '3' }), textStep('Gone.'), textStep('Second.')]);
	const agent = createAgent({ name: 'notes', version: '1.2.3', provider, tools: [del] });
	const server = await agent.serve({ corsOrigins: ['http://app.localhost'] });
	const call = (path, init = {}) =>
		fetch(`${server.url}${path}`, { ...init, headers: { authorization: `Bearer ${server.token}`, 'content-type': 'application/json', ...init.headers } });
	try {
		assert.match(server.url, /^http:\/\/127\.0\.0\.1:\d+$/);
		assert.ok(server.token.length >= 32);

		let r = await fetch(`${server.url}/v1/info`);
		assert.equal(r.status, 401);
		assertSchema('errorResponse', await r.json());
		r = await fetch(`${server.url}/v1/info`, { headers: { authorization: 'Bearer wrong' } });
		assert.equal(r.status, 401);

		r = await call('/v1/info');
		const info = await r.json();
		assertSchema('agentInfo', info);
		assert.equal(info.agent.version, '1.2.3');

		r = await call('/v1/models');
		const models = await r.json();
		assertSchema('modelList', models);
		assert.equal(models.default, info.model);
		assert.deepEqual(models.models.map((m) => m.id), [info.model]);

		r = await call('/v1/sessions', { method: 'POST', body: JSON.stringify({ title: 'Notes' }) });
		assert.equal(r.status, 201);
		const session = await r.json();
		assertSchema('session', session);

		r = await call(`/v1/sessions/${session.id}/messages`, { method: 'POST', body: JSON.stringify({ text: 'delete note 3' }) });
		assert.equal(r.headers.get('content-type'), 'text/event-stream; charset=utf-8');
		const events = await readStream(r, async (event) => {
			if (event.type === 'approval_request') {
				assert.equal(event.summary, 'Delete note 3.');
				const busy = await call(`/v1/sessions/${session.id}/messages`, { method: 'POST', body: JSON.stringify({ text: 'again' }) });
				assert.equal(busy.status, 409);
				const wrong = await call(`/v1/sessions/${session.id}/approvals`, { method: 'POST', body: JSON.stringify({ callId: 'c_nope', approved: true }) });
				assert.equal(wrong.status, 404);
				const ok = await call(`/v1/sessions/${session.id}/approvals`, { method: 'POST', body: JSON.stringify({ callId: event.callId, approved: true }) });
				assert.equal(ok.status, 204);
			}
		});
		assert.equal(deleted, 1);
		assert.equal(events.at(-1).type, 'done');
		assert.equal(events.at(-1).stopReason, 'end');

		r = await call(`/v1/sessions/${session.id}`);
		const saved = await r.json();
		assertSchema('session', saved);
		assert.equal(saved.messages.length, 4);
		r = await call('/v1/sessions');
		const list = await r.json();
		assertSchema('sessionList', list);
		assert.equal(list.sessions[0].messageCount, 4);

		for (const [path, body, status] of [
			[`/v1/sessions/${session.id}/messages`, '{"text":""}', 400],
			[`/v1/sessions/${session.id}/messages`, 'not json', 400],
			['/v1/sessions/s_missing/messages', '{"text":"x"}', 404],
			['/v1/sessions', '{"extra":1}', 400],
			['/v1/nothing', '{}', 404],
		]) {
			r = await call(path, { method: 'POST', body });
			assert.equal(r.status, status, `${path} ${body}`);
			assertSchema('errorResponse', await r.json());
		}

		r = await fetch(`${server.url}/v1/info`, { method: 'OPTIONS', headers: { origin: 'http://app.localhost' } });
		assert.equal(r.status, 204);
		assert.equal(r.headers.get('access-control-allow-origin'), 'http://app.localhost');
		r = await fetch(`${server.url}/v1/info`, { method: 'OPTIONS', headers: { origin: 'http://evil.example' } });
		assert.equal(r.headers.get('access-control-allow-origin'), null);
	} finally {
		await server.close();
	}
});

test('serve: cancel stops a turn waiting for approval; remote hosts need allowRemote', async () => {
	const del = defineTool({ name: 'x.delete', description: 'd', input: { type: 'object' }, access: ['delete'], run: () => 'deleted' });
	const agent = createAgent({ name: 'a', provider: scriptedProvider([toolStep('x.delete', {})]), tools: [del] });
	const server = await agent.serve({ token: 'fixed-token-for-test' });
	const call = (path, init = {}) => fetch(`${server.url}${path}`, { ...init, headers: { authorization: 'Bearer fixed-token-for-test', ...init.headers } });
	try {
		const session = await (await call('/v1/sessions', { method: 'POST', body: '{}' })).json();
		const r = await call(`/v1/sessions/${session.id}/messages`, { method: 'POST', body: '{"text":"delete"}' });
		const events = await readStream(r, async (event) => {
			if (event.type === 'approval_request') assert.equal((await call(`/v1/sessions/${session.id}/cancel`, { method: 'POST' })).status, 204);
		});
		assert.equal(events.at(-1).stopReason, 'cancelled');
	} finally {
		await server.close();
	}
	await assert.rejects(agent.serve({ host: '0.0.0.0' }), /allowRemote/);
});

test('serve: approvals are per session even when two sessions wait on the same call id', async () => {
	let deleted = 0;
	const del = defineTool({ name: 'x.delete', description: 'd', input: { type: 'object' }, access: ['delete'], run: () => (deleted++, 'deleted') });
	// The scripted provider gives every call of a tool the same id, like providers that number calls per answer.
	const provider = scriptedProvider([toolStep('x.delete', {}), toolStep('x.delete', {}), textStep('One.'), textStep('Two.')]);
	const agent = createAgent({ name: 'a', provider, tools: [del] });
	const server = await agent.serve({ token: 'fixed-token-for-test' });
	const call = (path, init = {}) => fetch(`${server.url}${path}`, { ...init, headers: { authorization: 'Bearer fixed-token-for-test', ...init.headers } });
	try {
		const one = await (await call('/v1/sessions', { method: 'POST', body: '{}' })).json();
		const two = await (await call('/v1/sessions', { method: 'POST', body: '{}' })).json();
		const asked = [];
		let ready;
		const bothAsked = new Promise((resolve) => (ready = resolve));
		const turn = (session) =>
			call(`/v1/sessions/${session.id}/messages`, { method: 'POST', body: '{"text":"delete"}' }).then((r) =>
				readStream(r, async (event) => {
					if (event.type !== 'approval_request') return;
					asked.push(event);
					if (asked.length === 2) ready();
				}),
			);
		const turns = [turn(one), turn(two)];
		await bothAsked;
		assert.equal(asked[0].callId, asked[1].callId);
		for (const session of [one, two]) {
			const r = await call(`/v1/sessions/${session.id}/approvals`, { method: 'POST', body: JSON.stringify({ callId: asked[0].callId, approved: true }) });
			assert.equal(r.status, 204, `approval for ${session.id}`);
		}
		const done = await Promise.all(turns);
		assert.deepEqual(done.map((events) => events.at(-1).stopReason), ['end', 'end']);
		assert.equal(deleted, 2);
		const bad = await call('/v1/sessions/%E0%A4%A', { method: 'GET' });
		assert.equal(bad.status, 400);
		assertSchema('errorResponse', await bad.json());
	} finally {
		await server.close();
	}
});
