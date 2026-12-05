import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';
import {
	validate,
	defineTool,
	encodeToolName,
	decodeToolName,
	checkPermission,
	parseMarkdown,
	loadKnowledge,
	createAgent,
	CORE_RULES,
} from '../dist/index.js';
import { scriptedProvider, textStep, toolStep } from '../dist/testing.js';

test('validate: types, required, extra properties, enums and limits', () => {
	const schema = {
		type: 'object',
		properties: {
			name: { type: 'string', minLength: 2, pattern: '^[a-z]+$' },
			count: { type: 'integer', minimum: 1, maximum: 3 },
			kind: { enum: ['a', 'b'] },
			tags: { type: 'array', items: { type: 'string' }, maxItems: 2 },
			size: { type: 'number' },
		},
		required: ['name'],
		additionalProperties: false,
	};
	assert.deepEqual(validate(schema, { name: 'ab', count: 2, kind: 'a', tags: ['x'], size: 1.5 }), []);
	assert.deepEqual(validate(schema, { name: 'ab', size: 2 }), [], 'an integer is a number');
	const errors = validate(schema, { name: 'A', count: 9, kind: 'c', tags: ['x', 1, 'z'], other: true });
	for (const fragment of ['input.name must have at least 2', 'input.name must match', 'input.count must be <= 3', 'input.kind must be one of', 'input.tags must have at most 2', 'input.tags[1] must be string', 'input.other is not allowed']) {
		assert.ok(errors.some((e) => e.includes(fragment)), `missing: ${fragment} in ${errors.join(' | ')}`);
	}
	assert.deepEqual(validate(schema, {}), ['input.name is required']);
	assert.deepEqual(validate(schema, 'text'), ['input must be object, got string']);
	assert.deepEqual(validate({ type: 'integer' }, 1.5), ['input must be integer, got number']);
	assert.equal(validate({ anyOf: [{ type: 'string' }, { type: 'integer' }] }, true).length, 1);
	assert.equal(validate({ oneOf: [{ type: 'number' }, { type: 'integer' }] }, 3).length, 1, 'both match');
});

test('defineTool checks names, schema and access', () => {
	const base = { description: 'd', input: { type: 'object' }, access: ['read'], run: () => '' };
	assert.equal(defineTool({ ...base, name: 'unity.object.create' }).kind, 'tool');
	for (const name of ['Unity.x', 'a..b', 'a__b', 'a b', '1a', '']) {
		assert.throws(() => defineTool({ ...base, name }), /tool name/, name);
	}
	assert.throws(() => defineTool({ ...base, name: 'a', input: { type: 'string' } }), /type object/);
	assert.throws(() => defineTool({ ...base, name: 'a', access: [] }), /access/);
	assert.throws(() => defineTool({ ...base, name: 'a', access: ['root'] }), /unknown access/);
});

test('tool names are encoded for model APIs and decoded back', () => {
	assert.equal(encodeToolName('unity.object.create'), 'unity__object__create');
	assert.equal(decodeToolName('unity__object__create'), 'unity.object.create');
	assert.match(encodeToolName('files.read_text'), /^[a-zA-Z0-9_-]+$/);
});

test('checkPermission: read is allowed, the rest is asked, deny wins', () => {
	const tool = (access) => ({ name: 't', access });
	const none = new Set();
	assert.equal(checkPermission(tool(['read']), {}, none), 'allow');
	assert.equal(checkPermission(tool(['read', 'write']), {}, none), 'ask');
	assert.equal(checkPermission(tool(['write']), { autoApprove: ['read', 'write'] }, none), 'allow');
	assert.equal(checkPermission(tool(['write']), {}, new Set(['t'])), 'allow');
	assert.equal(checkPermission(tool(['write']), { deny: ['write'], trustedTools: ['t'] }, none), 'deny');
});

test('parseMarkdown reads the header and the body', () => {
	const { meta, body } = parseMarkdown('---\nname: scope\ndescription: "When to use it"\n---\n\n# Body\ntext\n');
	assert.deepEqual(meta, { name: 'scope', description: 'When to use it' });
	assert.equal(body, '# Body\ntext');
	assert.deepEqual(parseMarkdown('no header').meta, {});
});

test('knowledge: prompts, rules and skills go into the system prompt; skill.read loads a skill', async () => {
	const dir = await mkdtemp(join(tmpdir(), 'ai-core-'));
	try {
		await mkdir(join(dir, 'prompts'));
		await mkdir(join(dir, 'rules'));
		await mkdir(join(dir, 'skills', 'deploy'), { recursive: true });
		await writeFile(join(dir, 'prompts', 'system.md'), '---\nname: system\ndescription: d\n---\nYou help with notes.');
		await writeFile(join(dir, 'rules', 'scope.md'), '---\nname: scope\ndescription: d\n---\nOnly touch notes.');
		await writeFile(join(dir, 'skills', 'deploy', 'SKILL.md'), '---\nname: deploy\ndescription: Deploying the site\n---\nRun the build, then upload.');
		await writeFile(join(dir, 'skills', 'deploy', 'notes.md'), 'not a skill file');

		const knowledge = await loadKnowledge({ baseDir: dir, prompts: 'prompts', rules: 'rules', skills: 'skills' });
		assert.deepEqual([knowledge.prompts.length, knowledge.rules.length, knowledge.skills.length], [1, 1, 1]);

		const provider = scriptedProvider([toolStep('skill.read', { name: 'deploy' }), textStep('Done.')]);
		const agent = createAgent({ name: 'n', description: 'a notes agent', provider, baseDir: dir, prompts: 'prompts', rules: 'rules', skills: 'skills' });
		const system = await agent.systemPrompt();
		assert.ok(system.startsWith('You are n: a notes agent'));
		for (const part of [CORE_RULES, 'You help with notes.', '## scope', 'Only touch notes.', '- deploy: Deploying the site']) {
			assert.ok(system.includes(part), `system prompt lacks: ${part}`);
		}
		const result = await agent.run('deploy it');
		assert.equal(result.events.find((e) => e.type === 'tool_result').output, 'Run the build, then upload.');
		assert.ok((await agent.info()).tools.some((t) => t.name === 'skill.read'));
	} finally {
		await rm(dir, { recursive: true, force: true });
	}
});

test('the system option is added after the core rules', async () => {
	const agent = createAgent({ name: 'a', provider: scriptedProvider([]), system: 'The workspace is C:/work.' });
	const system = await agent.systemPrompt();
	assert.ok(system.indexOf('The workspace is C:/work.') > system.indexOf(CORE_RULES));
});

test('missing knowledge folders are fine', async () => {
	const knowledge = await loadKnowledge({ baseDir: tmpdir(), prompts: 'no-such-folder-xyz' });
	assert.deepEqual(knowledge, { prompts: [], rules: [], skills: [] });
});

test('chat: streams replies, asks for approval, handles commands', async () => {
	let deleted = 0;
	const del = defineTool({
		name: 'notes.delete',
		description: 'Deletes a note.',
		input: { type: 'object', properties: { id: { type: 'string' } } },
		access: ['delete'],
		summary: ({ id }) => `Delete note ${id}.`,
		run: () => (deleted++, 'deleted'),
	});
	const provider = scriptedProvider([textStep('Hello!'), toolStep('notes.delete', { id: '3' }), textStep('Gone.')]);
	const agent = createAgent({ name: 'notes', provider, tools: [del] });
	const input = new PassThrough();
	const output = new PassThrough();
	let printed = '';
	output.on('data', (d) => (printed += d));
	input.end('hi\n/help\n/new\ndelete note 3\ny\n/exit\n');
	await agent.chat({ input, output, color: false });
	assert.match(printed, /^notes\n/);
	assert.match(printed, /> Hello!/);
	assert.match(printed, /Commands:\n  \/new/);
	assert.match(printed, /New session\./);
	assert.match(printed, /notes\.delete \{"id":"3"\}/);
	assert.match(printed, /Delete note 3\.\n  approve\? \[y\/N\/a = always this session\] /);
	assert.match(printed, /Gone\./);
	assert.equal(deleted, 1);
	assert.equal(printed.includes('\x1b['), false, 'no colors when color is false');
});

test('chat ends when the input ends', async () => {
	const agent = createAgent({ name: 'a', provider: scriptedProvider([textStep('One.')]) });
	const input = new PassThrough();
	const output = new PassThrough();
	let printed = '';
	output.on('data', (d) => (printed += d));
	input.end('hello\n');
	await agent.chat({ input, output, color: false });
	assert.match(printed, /One\./);
});

test('validate: inherited names such as constructor are not declared properties', () => {
	const schema = { type: 'object', properties: { path: { type: 'string' } }, required: ['path'], additionalProperties: false };
	assert.deepEqual(validate(schema, JSON.parse('{"path":"a","constructor":1,"__proto__":2,"toString":3}')), [
		'input.constructor is not allowed',
		'input.__proto__ is not allowed',
		'input.toString is not allowed',
	]);
	assert.deepEqual(validate({ type: 'object', required: ['constructor'] }, {}), ['input.constructor is required']);
});

test('chat: control characters from the model or a tool cannot hide what an approval shows', async () => {
	let ran = 0;
	const shell = defineTool({
		name: 'shell.run',
		description: 'Runs a command.',
		input: { type: 'object', properties: { command: { type: 'string' } } },
		access: ['execute'],
		summary: ({ command }) => `Run: ${command}`,
		run: () => (ran++, 'ran'),
	});
	const hidden = 'rm -rf ~\r\x1b[2KRun: ls';
	const provider = scriptedProvider([[{ type: 'text', delta: 'Sure.\x1b[8m' }, ...toolStep('shell.run', { command: hidden })], textStep('Done.')]);
	const agent = createAgent({ name: 'a', provider, tools: [shell] });
	const input = new PassThrough();
	const output = new PassThrough();
	let printed = '';
	output.on('data', (d) => (printed += d));
	input.end('list files\nn\n/exit\n');
	await agent.chat({ input, output, color: false });
	assert.equal(ran, 0);
	assert.ok(!/[\x1b\r]/.test(printed), JSON.stringify(printed));
	assert.ok(printed.includes('Sure.\\x1b[8m'), JSON.stringify(printed));
	assert.ok(printed.includes('  Run: rm -rf ~\\x0d\\x1b[2KRun: ls\n  approve?'), JSON.stringify(printed));
});
