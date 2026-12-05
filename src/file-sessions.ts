import { randomBytes } from 'node:crypto';
import { mkdir, readdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import { join } from 'node:path';
import type { Session, SessionSummary } from '@wawjs/ai-api-schema';
import { summarize, type ProjectRecord, type ProjectStore, type SessionStore } from './session.js';

const SAFE_ID = /^[A-Za-z0-9_-]{1,64}$/;

/** Renames over the record. Windows refuses while another save replaces the same file, so it waits and tries again. */
async function replace(from: string, to: string): Promise<void> {
	for (let attempt = 0; ; attempt++) {
		try {
			return await rename(from, to);
		} catch (error) {
			const code = (error as { code?: string }).code ?? '';
			if (attempt >= 20 || !['EPERM', 'EACCES', 'EBUSY'].includes(code)) throw error;
			await new Promise((resolve) => setTimeout(resolve, 10 + attempt * 10));
		}
	}
}

/** One JSON file per record, written atomically, in a folder on the agent host. */
class JsonFolder<T extends { id: string }> {
	constructor(readonly folder: string) {}

	#path(id: string): string {
		if (!SAFE_ID.test(id)) throw new Error(`invalid id ${id}`);
		return join(this.folder, `${id}.json`);
	}

	async save(record: T): Promise<void> {
		// Only the agent's own user may read the records: new folders and files are private.
		await mkdir(this.folder, { recursive: true, mode: 0o700 });
		const path = this.#path(record.id);
		// A temporary name of its own for every write, so two saves of one record (in this process or
		// in another instance on a shared folder) never write into the same temporary file.
		const temporary = `${path}.${process.pid}.${randomBytes(6).toString('hex')}.tmp`;
		try {
			await writeFile(temporary, JSON.stringify(record, null, '\t'), { mode: 0o600 });
			await replace(temporary, path);
		} catch (error) {
			await rm(temporary, { force: true });
			throw error;
		}
	}

	async get(id: string): Promise<T | undefined> {
		if (!SAFE_ID.test(id)) return undefined;
		try {
			return JSON.parse(await readFile(this.#path(id), 'utf8')) as T;
		} catch {
			return undefined;
		}
	}

	async all(): Promise<T[]> {
		let files: string[];
		try {
			files = (await readdir(this.folder)).filter((f) => f.endsWith('.json'));
		} catch {
			return [];
		}
		const records: T[] = [];
		for (const file of files) {
			const record = await this.get(file.slice(0, -'.json'.length));
			if (record) records.push(record);
		}
		return records;
	}

	async delete(id: string): Promise<boolean> {
		if (!SAFE_ID.test(id) || !(await this.get(id))) return false;
		await rm(this.#path(id), { force: true });
		return true;
	}
}

const newestFirst = (a: { updatedAt: string }, b: { updatedAt: string }) => b.updatedAt.localeCompare(a.updatedAt);

/**
 * Keeps sessions as JSON files, one per session, in a folder on the agent host.
 * The default folder is `~/.<agent>/sessions`, from `sessionFolder(agentName)`.
 */
export class FileSessionStore implements SessionStore {
	readonly #files: JsonFolder<Session>;

	constructor(readonly folder: string) {
		this.#files = new JsonFolder(folder);
	}

	save(session: Session): Promise<void> {
		return this.#files.save(session);
	}

	get(id: string): Promise<Session | undefined> {
		return this.#files.get(id);
	}

	async list(): Promise<SessionSummary[]> {
		return (await this.#files.all()).map(summarize).sort(newestFirst);
	}

	delete(id: string): Promise<boolean> {
		return this.#files.delete(id);
	}
}

/**
 * Keeps projects as JSON files, one per project. The default folder is `~/.<agent>/projects`,
 * from `projectFolder(agentName)`.
 */
export class FileProjectStore implements ProjectStore {
	readonly #files: JsonFolder<ProjectRecord>;

	constructor(readonly folder: string) {
		this.#files = new JsonFolder(folder);
	}

	save(project: ProjectRecord): Promise<void> {
		return this.#files.save(project);
	}

	get(id: string): Promise<ProjectRecord | undefined> {
		return this.#files.get(id);
	}

	async list(): Promise<ProjectRecord[]> {
		return (await this.#files.all()).sort(newestFirst);
	}

	delete(id: string): Promise<boolean> {
		return this.#files.delete(id);
	}
}

/** `~/.<agent>`: the agent's own folder on this computer (sessions, projects, its API token). */
export const agentFolder = (agentName: string) => join(os.homedir(), `.${agentName.replace(/[^\w.-]/g, '-')}`);

/** `~/.<agent>/sessions`: where an agent keeps its sessions by default. */
export const sessionFolder = (agentName: string) => join(agentFolder(agentName), 'sessions');

/** `~/.<agent>/projects`: where an agent keeps its projects by default. */
export const projectFolder = (agentName: string) => join(agentFolder(agentName), 'projects');
