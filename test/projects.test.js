import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';
import Ajv2020 from 'ajv/dist/2020.js';
import addFormats from 'ajv-formats';
import { schemas } from '@wawjs/ai-api-schema';
import { AgentError, createAgent, defineTool, FileProjectStore, FileSessionStore } from '../dist/index.js';
import { scriptedProvider, textStep, toolStep } from '../dist/testing.js';
import { assertSchema } from './helpers.js';

const ajv = new Ajv2020({ allErrors: true });
addFormats(ajv);
for (const [file, schema] of Object.entries(schemas)) ajv.addSchema(schema, file);
const projectValid = ajv.compile({ $ref: 'project.json' });
const projectListValid = ajv.compile({ $ref: 'project.json#/$defs/ProjectList' });
const assertProject = (p) => assert.ok(projectValid(p), JSON.stringify(projectValid.errors));

const temp = () => mkdtemp(join(tmpdir(), 'ai-core-projects-'));

test('projects: create, rename, count sessions, delete keeps the sessions', async () => {
	const agent = createAgent({ name: 'p', provider: scriptedProvider([]) });
	const project = await agent.createProject('  Space game ');
	assertProject(project);
	assert.equal(project.name, 'Space game');
	assert.equal(project.folder, undefined, 'no workspace root, no folder');

	const a = await agent.createSession({ projectId: project.id });
	const b = await agent.createSession();
	assert.equal(a.projectId, project.id);
	await agent.updateSession(b.id, { projectId: project.id, title: 'Levels' });
	assert.equal((await agent.getProject(project.id)).sessionCount, 2);

	const renamed = await agent.updateProject(project.id, { name: 'Space game 2' });
	assert.equal(renamed.name, 'Space game 2');
	await agent.updateSession(a.id, { projectId: null });
	assert.equal((await agent.sessions.get(a.id)).projectId, undefined);

	await agent.deleteProject(project.id);
	assert.deepEqual(await agent.listProjects(), []);
	const left = await agent.sessions.get(b.id);
	assert.equal(left.title, 'Levels');
	assert.equal(left.projectId, undefined);
	assertSchema('session', left);
});

test('projects: unknown ids, bad names and folders fail with AgentError codes', async () => {
	const agent = createAgent({ name: 'p', provider: scriptedProvider([]) });
	await assert.rejects(agent.createSession({ projectId: 'p_nope' }), (e) => e instanceof AgentError && e.code === 'not_found');
	await assert.rejects(agent.createProject('   '), (e) => e instanceof AgentError && e.code === 'bad_request');
	await assert.rejects(agent.createProject('x', { folder: 'x' }), /no workspace root/);
	await assert.rejects(agent.deleteSession('s_nope'), (e) => e.code === 'not_found');
});

test('projects: with a workspace root each project gets a folder and its turns run there', async () => {
	const root = await temp();
	try {
		const seen = [];
		const where = defineTool({
			name: 'where',
			description: 'Says where it runs.',
			input: { type: 'object', properties: {} },
			access: ['read'],
			run: (_input, { cwd }) => (seen.push(cwd), cwd),
		});
		const provider = scriptedProvider([toolStep('where', {}), textStep('done'), toolStep('where', {}), textStep('done')]);
		const agent = createAgent({ name: 'p', provider, tools: [where], workspaces: root, cwd: tmpdir() });
		const named = await agent.createProject('Game', { folder: 'games/space' });
		const auto = await agent.createProject('Other');
		assert.equal(named.folder, 'games/space');
		assert.equal(auto.folder, auto.id);
		assert.ok((await stat(join(root, 'games', 'space'))).isDirectory());
		await assert.rejects(agent.createProject('Bad', { folder: '../outside' }), (e) => e.code === 'bad_request');
		await assert.rejects(agent.updateProject(named.id, { folder: 'a/../../b' }), (e) => e.code === 'bad_request');

		await agent.run('where?', { session: await agent.createSession({ projectId: named.id }) });
		await agent.run('where?');
		assert.deepEqual(seen, [join(root, 'games', 'space'), tmpdir()]);
		assert.match(provider.requests[0].system, /working folder of this session is .*space/);
		assert.doesNotMatch(provider.requests[2].system, /working folder of this session/);
	} finally {
		await rm(root, { recursive: true, force: true });
	}
});

test('file stores keep projects and delete sessions; two agents can share the folders', async () => {
	const root = await temp();
	try {
		const stores = () => ({ sessions: new FileSessionStore(join(root, 'sessions')), projects: new FileProjectStore(join(root, 'projects')) });
		const one = createAgent({ name: 'p', provider: scriptedProvider([]), ...stores() });
		const two = createAgent({ name: 'p', provider: scriptedProvider([]), ...stores() });
		const project = await one.createProject('Shared');
		const session = await one.createSession({ projectId: project.id });
		assert.equal((await two.listProjects())[0].sessionCount, 1, 'the second instance sees the first one\'s work');
		await two.deleteSession(session.id);
		assert.equal(await one.sessions.get(session.id), undefined);
		assert.equal(await one.projects.delete('../escape'), false);
		await writeFile(join(root, 'projects', 'broken.json'), '{nope');
		assert.equal((await one.listProjects()).length, 1, 'a broken file is skipped');
	} finally {
		await rm(root, { recursive: true, force: true });
	}
});

test('chat: sessions and projects commands', async () => {
	const provider = scriptedProvider([textStep('One.'), textStep('Two.')]);
	const agent = createAgent({ name: 'notes', provider });
	const input = new PassThrough();
	const output = new PassThrough();
	let printed = '';
	output.on('data', (d) => (printed += d));
	input.end(
		[
			'first',
			'/title Shopping',
			'/project Home',
			'second',
			'/projects',
			'/sessions',
			'/project none',
			'/sessions',
			'/resume 1',
			'/move none',
			'/move nowhere',
			'/new',
			'/delete',
			'/resume s_nope',
			'/exit',
			'',
		].join('\n'),
	);
	await agent.chat({ input, output, color: false });
	assert.match(printed, /Renamed\./);
	assert.match(printed, /New project "Home"; a new session in it\./);
	assert.match(printed, /\*  1  Home  1 sessions/);
	assert.match(printed, /Continuing "Shopping"|Continuing "second"/);
	assert.match(printed, /now in no project/);
	assert.match(printed, /No project nowhere/);
	assert.match(printed, /Deleted; this is a new session\./);
	assert.match(printed, /No session s_nope\./);
	const titles = (await agent.sessions.list()).map((s) => s.title);
	assert.ok(titles.includes('Shopping'));
});

test('HTTP: projects and session update and delete', async () => {
	const root = await temp();
	const agent = createAgent({ name: 'p', provider: scriptedProvider([]), workspaces: root });
	const server = await agent.serve({ corsOrigins: ['http://app.localhost'] });
	const call = (path, init = {}) =>
		fetch(`${server.url}${path}`, { ...init, headers: { authorization: `Bearer ${server.token}`, 'content-type': 'application/json', ...init.headers } });
	try {
		const preflight = await fetch(`${server.url}/v1/projects`, { method: 'OPTIONS', headers: { origin: 'http://app.localhost' } });
		assert.match(preflight.headers.get('access-control-allow-methods'), /PATCH, DELETE/);

		let r = await call('/v1/projects', { method: 'POST', body: JSON.stringify({ name: 'Game', folder: 'game' }) });
		assert.equal(r.status, 201);
		const project = await r.json();
		assertProject(project);

		r = await call('/v1/projects', { method: 'POST', body: JSON.stringify({ name: 'Bad', folder: '../x' }) });
		assert.equal(r.status, 400);
		assertSchema('errorResponse', await r.json());

		r = await call('/v1/sessions', { method: 'POST', body: JSON.stringify({ projectId: project.id }) });
		const session = await r.json();
		assert.equal(session.projectId, project.id);
		r = await call('/v1/sessions', { method: 'POST', body: JSON.stringify({ projectId: 'p_nope' }) });
		assert.equal(r.status, 404);

		r = await call('/v1/projects');
		const list = await r.json();
		assert.ok(projectListValid(list), JSON.stringify(projectListValid.errors));
		assert.equal(list.projects[0].sessionCount, 1);

		r = await call(`/v1/sessions/${session.id}`, { method: 'PATCH', body: JSON.stringify({ title: 'Levels', projectId: null }) });
		const updated = await r.json();
		assertSchema('session', updated);
		assert.deepEqual([updated.title, updated.projectId], ['Levels', undefined]);
		r = await call(`/v1/sessions/${session.id}`, { method: 'PATCH', body: JSON.stringify({ nope: 1 }) });
		assert.equal(r.status, 400);

		r = await call(`/v1/projects/${project.id}`, { method: 'PATCH', body: JSON.stringify({ name: 'Game 2' }) });
		assert.equal((await r.json()).name, 'Game 2');
		r = await call(`/v1/projects/${project.id}`, { method: 'PATCH', body: JSON.stringify({}) });
		assert.equal(r.status, 400);

		r = await call(`/v1/sessions/${session.id}`, { method: 'DELETE' });
		assert.equal(r.status, 204);
		r = await call(`/v1/sessions/${session.id}`, { method: 'DELETE' });
		assert.equal(r.status, 404);
		r = await call(`/v1/projects/${project.id}`, { method: 'DELETE' });
		assert.equal(r.status, 204);
		r = await call(`/v1/projects/${project.id}`);
		assert.equal(r.status, 404);
	} finally {
		await server.close();
		await rm(root, { recursive: true, force: true });
	}
});

test('file stores: concurrent saves of one record never fail or leave a broken file; files are private', async () => {
	const root = await temp();
	try {
		const store = new FileSessionStore(join(root, 'sessions'));
		const base = { schemaVersion: '0.2.0', id: 's_same', agent: 'a', model: 'm', createdAt: 'x', updatedAt: 'x' };
		const saves = Array.from({ length: 20 }, (_, i) => store.save({ ...base, messages: [], title: 'x'.repeat(i * 5000) }));
		await Promise.all(saves);
		const text = await readFile(join(root, 'sessions', 's_same.json'), 'utf8');
		assert.equal(JSON.parse(text).id, 's_same');
		assert.deepEqual(await readdir(join(root, 'sessions')), ['s_same.json'], 'no temporary files are left');
		if (process.platform !== 'win32') {
			assert.equal((await stat(join(root, 'sessions'))).mode & 0o777, 0o700);
			assert.equal((await stat(join(root, 'sessions', 's_same.json'))).mode & 0o777, 0o600);
		}
	} finally {
		await rm(root, { recursive: true, force: true });
	}
});
