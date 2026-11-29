import { randomBytes } from 'node:crypto';
import type { Message, Session, SessionSummary } from '@wawjs/ai-api-schema';
import { SCHEMA_VERSION } from '@wawjs/ai-api-schema';

/** Short random ids with a prefix: s_ for sessions, m_ for messages, c_ for tool calls. */
export const newId = (prefix: string) => `${prefix}_${randomBytes(6).toString('hex')}`;

export const now = () => new Date().toISOString();

/** Where sessions are kept. ai-core ships a memory store and a folder store. */
export interface SessionStore {
	save(session: Session): Promise<void>;
	get(id: string): Promise<Session | undefined>;
	list(): Promise<SessionSummary[]>;
}

export function newSession(agent: string, model: string, title?: string): Session {
	const time = now();
	return {
		schemaVersion: SCHEMA_VERSION,
		id: newId('s'),
		agent,
		model,
		...(title ? { title } : {}),
		createdAt: time,
		updatedAt: time,
		messages: [],
	};
}

export function summarize(session: Session): SessionSummary {
	const { messages, schemaVersion, ...rest } = session;
	return { ...rest, messageCount: messages.length };
}

/** A title from the first user message, for sessions started without one. */
export function titleFrom(messages: Message[]): string | undefined {
	const first = messages.find((m) => m.role === 'user')?.content.find((p) => p.type === 'text');
	if (!first || first.type !== 'text') return undefined;
	const line = first.text.trim().split(/\r?\n/)[0];
	return line.length > 60 ? `${line.slice(0, 57)}...` : line;
}

/** Keeps sessions in memory; they are gone when the process exits. */
export class MemorySessionStore implements SessionStore {
	readonly #sessions = new Map<string, Session>();

	async save(session: Session): Promise<void> {
		this.#sessions.set(session.id, structuredClone(session));
	}

	async get(id: string): Promise<Session | undefined> {
		const session = this.#sessions.get(id);
		return session && structuredClone(session);
	}

	async list(): Promise<SessionSummary[]> {
		return [...this.#sessions.values()].map(summarize).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
	}
}
