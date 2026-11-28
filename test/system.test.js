import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, readdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { detectSystem, FileSessionStore, sessionFolder, createAgent } from '../dist/index.js';
import { scriptedProvider, textStep } from '../dist/testing.js';
import { assertSchema } from './helpers.js';

test('detectSystem reports this computer and never throws', async () => {
	const info = await detectSystem({ diskPath: tmpdir() });
	assert.ok(info.cpu.cores > 0);
	assert.ok(info.memory.totalBytes > info.memory.freeBytes);
	assert.ok(info.disk && info.disk.freeBytes > 0);
	assert.ok(Array.isArray(info.gpus));
	const missing = await detectSystem({ diskPath: join(tmpdir(), 'no-such-dir-xyz'), run: async () => null });
	assert.equal(missing.disk, null);
});

test('detectSystem reads nvidia-smi and leaves out the duplicate card', async () => {
	const run = async (file) => {
		if (file === 'nvidia-smi') return 'NVIDIA GeForce RTX 4070, 12282\n';
		if (file === 'powershell.exe') return JSON.stringify([{ Name: 'NVIDIA GeForce RTX 4070', AdapterRAM: 4293918720 }, { Name: 'Intel(R) UHD Graphics 770', AdapterRAM: 1073741824 }]);
		if (file === 'lspci') return '01:00.0 VGA compatible controller: NVIDIA Corporation AD104\n00:02.0 VGA compatible controller: Intel Corporation UHD 770\n';
		return null;
	};
	const info = await detectSystem({ run });
	assert.equal(info.gpus[0].vramBytes, 12282 * 1024 * 1024);
	assert.equal(info.gpus.filter((g) => g.vendor === 'nvidia').length, 1);
	if (process.platform !== 'darwin') assert.ok(info.gpus.some((g) => g.vendor === 'intel'));
});

test('FileSessionStore saves, lists and reloads sessions across agents', async () => {
	const dir = await mkdtemp(join(tmpdir(), 'ai-core-sessions-'));
	try {
		const store = new FileSessionStore(join(dir, 'sessions'));
		const agent = createAgent({ name: 'a', provider: scriptedProvider([textStep('one'), textStep('two')]), sessions: store });
		const first = await agent.run('first task');
		const second = createAgent({ name: 'a', provider: scriptedProvider([textStep('again')]), sessions: new FileSessionStore(join(dir, 'sessions')) });
		const loaded = await second.sessions.get(first.session.id);
		assertSchema('session', loaded);
		assert.equal(loaded.messages.length, 2);
		await second.run('continue', { session: first.session.id });
		const list = await store.list();
		assert.equal(list.length, 1);
		assert.equal(list[0].messageCount, 4);
		assert.deepEqual((await readdir(join(dir, 'sessions'))).filter((f) => f.endsWith('.tmp')), []);
		assert.equal(await store.get('../escape'), undefined);
		assert.deepEqual(await new FileSessionStore(join(dir, 'none')).list(), []);
	} finally {
		await rm(dir, { recursive: true, force: true });
	}
});

test('sessionFolder is under the home folder', () => {
	assert.match(sessionFolder('open unity'), /[\\/]\.open-unity[\\/]sessions$/);
});
