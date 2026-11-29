import { mkdir, readdir, readFile, rename, writeFile } from 'node:fs/promises';
import os from 'node:os';
import { join } from 'node:path';
import type { Session, SessionSummary } from '@wawjs/ai-api-schema';
import { summarize, type SessionStore } from './session.js';

const SAFE_ID = /^[A-Za-z0-9_-]{1,64}$/;

/**
 * Keeps sessions as JSON files, one per session, in a folder on the agent host.
 * The default folder is `~/.<agent>/sessions`, from `sessionFolder(agentName)`.
 */
export class FileSessionStore implements SessionStore {
	constructor(readonly folder: string) {}

	#path(id: string): string {
		if (!SAFE_ID.test(id)) throw new Error(`invalid session id ${id}`);
		return join(this.folder, `${id}.json`);
	}

	async save(session: Session): Promise<void> {
		await mkdir(this.folder, { recursive: true });
		const path = this.#path(session.id);
		const temporary = `${path}.${process.pid}.tmp`;
		await writeFile(temporary, JSON.stringify(session, null, '\t'));
		await rename(temporary, path);
	}

	async get(id: string): Promise<Session | undefined> {
		if (!SAFE_ID.test(id)) return undefined;
		try {
			return JSON.parse(await readFile(this.#path(id), 'utf8')) as Session;
		} catch {
			return undefined;
		}
	}

	async list(): Promise<SessionSummary[]> {
		let files: string[];
		try {
			files = (await readdir(this.folder)).filter((f) => f.endsWith('.json'));
		} catch {
			return [];
		}
		const summaries: SessionSummary[] = [];
		for (const file of files) {
			const session = await this.get(file.slice(0, -'.json'.length));
			if (session) summaries.push(summarize(session));
		}
		return summaries.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
	}
}

/** `~/.<agent>/sessions`: where an agent keeps its sessions by default. */
export const sessionFolder = (agentName: string) => join(os.homedir(), `.${agentName.replace(/[^\w.-]/g, '-')}`, 'sessions');
