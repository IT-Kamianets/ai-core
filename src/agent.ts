import type { AgentInfo, DoneEvent, ModelInfo, ModelList, Event, Message, Part, Project, Session, ToolCallPart, ToolResultPart } from '@wawjs/ai-api-schema';
import { SCHEMA_VERSION } from '@wawjs/ai-api-schema';
import { mkdir } from 'node:fs/promises';
import { resolve } from 'node:path';
import { AgentError } from './errors.js';
import { validate } from './json-schema.js';
import { buildSystemPrompt, loadKnowledge, type Knowledge } from './knowledge.js';
import { checkPermission, type ApprovalDecision, type Approver, type PermissionPolicy } from './permissions.js';
import type { Provider, ToolSpec } from './provider.js';
import {
	MemoryProjectStore,
	MemorySessionStore,
	newId,
	newSession,
	now,
	titleFrom,
	type ProjectRecord,
	type ProjectStore,
	type SessionStore,
} from './session.js';
import { defineTool, type Tool, type ToolOutput } from './tool.js';
import { chat, type ChatOptions } from './terminal.js';
import { serve, type AgentServer, type ServeOptions } from './http.js';

export interface AgentOptions {
	name: string;
	version?: string;
	description?: string;
	provider: Provider;
	tools?: Tool[];
	/** Folders of Markdown files, relative to baseDir. */
	prompts?: string | string[];
	rules?: string | string[];
	skills?: string | string[];
	/** Extra system prompt text, after the core rules. */
	system?: string;
	/** Where relative folders are resolved. Default: the current folder. */
	baseDir?: string;
	/** The folder tools work in. Default: the current folder. */
	cwd?: string;
	permissions?: PermissionPolicy;
	/** Model calls per turn before the agent stops. Default 25. */
	maxSteps?: number;
	sessions?: SessionStore;
	/**
	 * The root of project folders, usually on a server. When set, every project gets a folder under it
	 * and its sessions work there; without it, every session works in cwd.
	 */
	workspaces?: string;
	/** Where projects (named groups of sessions) are kept. Default: in memory. */
	projects?: ProjectStore;
}


export interface TurnOptions {
	/** Asked when a tool needs approval. Without one, such tools are refused. */
	approve?: Approver;
	signal?: AbortSignal;
}

export interface RunResult {
	/** The text of the agent's last message. */
	text: string;
	stopReason: DoneEvent['stopReason'];
	session: Session;
	events: Event[];
}

type EventBody = Event extends infer E ? (E extends Event ? Omit<E, 'schemaVersion' | 'sessionId' | 'seq'> : never) : never;

const isRecord = (value: unknown): value is Record<string, unknown> =>
	typeof value === 'object' && value !== null && !Array.isArray(value);

const errorMessage = (error: unknown) => (error instanceof Error ? error.message : String(error));

export class Agent {
	readonly name: string;
	readonly version: string;
	readonly description?: string;
	readonly provider: Provider;
	readonly tools: ReadonlyMap<string, Tool>;
	readonly sessions: SessionStore;
	readonly projects: ProjectStore;
	readonly cwd: string;
	/** The root of project folders, when the agent has one. */
	readonly workspaces?: string;
	readonly #options: AgentOptions;
	#ready?: Promise<{ system: string; knowledge: Knowledge; specs: ToolSpec[] }>;
	readonly #remembered = new Map<string, Set<string>>();
	readonly #busy = new Set<string>();

	constructor(options: AgentOptions) {
		if (!options.name?.trim()) throw new Error('createAgent: name is required');
		if (options.provider?.kind !== 'provider') throw new Error('createAgent: provider must come from defineProvider');
		this.#options = options;
		this.name = options.name;
		this.version = options.version ?? '0.0.0';
		this.description = options.description;
		this.provider = options.provider;
		this.sessions = options.sessions ?? new MemorySessionStore();
		this.projects = options.projects ?? new MemoryProjectStore();
		this.cwd = options.cwd ?? process.cwd();
		if (options.workspaces) this.workspaces = resolve(options.workspaces);
		const tools = new Map<string, Tool>();
		for (const tool of options.tools ?? []) {
			if (tool?.kind !== 'tool') throw new Error('createAgent: every tool must come from defineTool');
			if (tools.has(tool.name)) throw new Error(`createAgent: two tools are named ${tool.name}`);
			tools.set(tool.name, tool);
		}
		this.tools = tools;
	}

	/** Loads prompts, rules and skills once. Every other method waits for it. */
	ready() {
		this.#ready ??= (async () => {
			const o = this.#options;
			const knowledge = await loadKnowledge({ baseDir: o.baseDir ?? process.cwd(), prompts: o.prompts, rules: o.rules, skills: o.skills });
			if (knowledge.skills.length && !this.tools.has('skill.read')) {
				(this.tools as Map<string, Tool>).set('skill.read', skillTool(knowledge));
			}
			const specs = [...this.tools.values()].map((t) => ({ name: t.name, description: t.description, input: t.input }));
			return { knowledge, specs, system: buildSystemPrompt({ name: this.name, description: this.description, system: o.system }, knowledge) };
		})();
		return this.#ready;
	}

	/** The system prompt sent to the model, for inspection and tests. */
	async systemPrompt(): Promise<string> {
		return (await this.ready()).system;
	}

	async info(): Promise<AgentInfo> {
		await this.ready();
		return {
			schemaVersion: SCHEMA_VERSION,
			agent: { name: this.name, version: this.version, ...(this.description ? { description: this.description } : {}) },
			model: this.provider.model,
			tools: [...this.tools.values()].map((t) => ({ name: t.name, description: t.description, access: [...t.access] })),
		};
	}

	/**
	 * The models a new session may ask for (GET /v1/models). The default model is always listed; when the
	 * provider cannot list its models (Ollama not running, no key), the list holds only the default.
	 */
	async models(): Promise<ModelList> {
		const fallback: ModelInfo = { id: this.provider.model };
		let models: ModelInfo[] = [];
		try {
			models = (await this.provider.models?.()) ?? [];
		} catch {
			models = [];
		}
		if (!models.some((m) => m.id === fallback.id)) models = [fallback, ...models];
		return { schemaVersion: SCHEMA_VERSION, provider: this.provider.name, default: this.provider.model, models };
	}

	async createSession(options: { title?: string; model?: string; projectId?: string } = {}): Promise<Session> {
		if (options.projectId) await this.#project(options.projectId);
		const session = newSession(this.name, options.model ?? this.provider.model, options.title, options.projectId);
		await this.sessions.save(session);
		if (options.projectId) await this.#touchProject(options.projectId);
		return session;
	}

	/** Renames a session or moves it to another project; projectId null takes it out of its project. */
	async updateSession(id: string, changes: { title?: string; projectId?: string | null }): Promise<Session> {
		const session = await this.#session(id);
		if (this.#busy.has(id)) throw new AgentError('busy', `Session ${id} is running a turn; change it when the turn is over.`);
		if (changes.projectId) await this.#project(changes.projectId);
		if (changes.title !== undefined) session.title = changes.title;
		if (changes.projectId === null) delete session.projectId;
		else if (changes.projectId !== undefined) session.projectId = changes.projectId;
		session.updatedAt = now();
		await this.sessions.save(session);
		if (changes.projectId) await this.#touchProject(changes.projectId);
		return session;
	}

	async deleteSession(id: string): Promise<void> {
		if (this.#busy.has(id)) throw new AgentError('busy', `Session ${id} is running a turn; stop it first.`);
		if (!(await this.sessions.delete(id))) throw new AgentError('not_found', `No session ${id}.`);
		this.#remembered.delete(id);
	}

	/** Projects, most recently updated first, with how many sessions each holds. */
	async listProjects(): Promise<Project[]> {
		const counts = new Map<string, number>();
		for (const s of await this.sessions.list()) if (s.projectId) counts.set(s.projectId, (counts.get(s.projectId) ?? 0) + 1);
		return (await this.projects.list()).map((p) => ({ schemaVersion: SCHEMA_VERSION, ...p, sessionCount: counts.get(p.id) ?? 0 }));
	}

	async getProject(id: string): Promise<Project> {
		const record = await this.#project(id);
		const sessionCount = (await this.sessions.list()).filter((s) => s.projectId === id).length;
		return { schemaVersion: SCHEMA_VERSION, ...record, sessionCount };
	}

	/**
	 * Creates a project. With a workspace root, the project also gets a folder under it (the one asked
	 * for, or one named after the project id), created on disk; its sessions work there.
	 */
	async createProject(name: string, options: { folder?: string } = {}): Promise<Project> {
		const time = now();
		const id = newId('p');
		const folder = this.workspaces ? this.#folderName(options.folder ?? id) : this.#noFolders(options.folder);
		if (folder) await mkdir(resolve(this.workspaces!, folder), { recursive: true });
		const record: ProjectRecord = { id, name: projectName(name), ...(folder ? { folder } : {}), createdAt: time, updatedAt: time };
		await this.projects.save(record);
		return { schemaVersion: SCHEMA_VERSION, ...record, sessionCount: 0 };
	}

	/** Renames a project or points it at another folder under the workspace root. */
	async updateProject(id: string, changes: { name?: string; folder?: string }): Promise<Project> {
		const record = await this.#project(id);
		if (changes.name !== undefined) record.name = projectName(changes.name);
		if (changes.folder !== undefined) {
			record.folder = this.workspaces ? this.#folderName(changes.folder) : this.#noFolders(changes.folder);
			await mkdir(resolve(this.workspaces!, record.folder!), { recursive: true });
		}
		await this.projects.save({ ...record, updatedAt: now() });
		return this.getProject(id);
	}

	/** The folder a session's tools work in: its project's folder when there is one, else the agent's cwd. */
	async workingFolder(session: Session): Promise<string> {
		if (!this.workspaces || !session.projectId) return this.cwd;
		const project = await this.projects.get(session.projectId);
		return project?.folder ? resolve(this.workspaces, project.folder) : this.cwd;
	}

	#folderName(folder: string): string {
		const clean = folder.replace(/\\/g, '/').replace(/^\/+|\/+$/g, '');
		const parts = clean.split('/');
		if (!clean || clean.length > 200 || parts.some((p) => !/^[A-Za-z0-9._-]+$/.test(p) || p === '.' || p === '..')) {
			throw new AgentError('bad_request', 'A project folder is a relative path of letters, digits, dots, dashes and underscores.');
		}
		return clean;
	}

	#noFolders(folder: string | undefined): undefined {
		if (folder !== undefined) throw new AgentError('bad_request', 'This agent has no workspace root, so its projects have no folders.');
		return undefined;
	}

	/** Deletes a project; its sessions stay, in no project. */
	async deleteProject(id: string): Promise<void> {
		await this.#project(id);
		for (const summary of await this.sessions.list()) {
			if (summary.projectId !== id) continue;
			const session = await this.sessions.get(summary.id);
			if (!session) continue;
			delete session.projectId;
			await this.sessions.save(session);
		}
		await this.projects.delete(id);
	}

	async #session(id: string): Promise<Session> {
		const session = await this.sessions.get(id);
		if (!session) throw new AgentError('not_found', `No session ${id}.`);
		return session;
	}

	async #project(id: string): Promise<ProjectRecord> {
		const project = await this.projects.get(id);
		if (!project) throw new AgentError('not_found', `No project ${id}.`);
		return project;
	}

	async #touchProject(id: string): Promise<void> {
		const project = await this.projects.get(id);
		if (project) await this.projects.save({ ...project, updatedAt: now() });
	}

	/**
	 * Runs one turn: adds the user's message, then calls the model and the tools it asks for until
	 * the model answers without tools. Yields every step as an ai-api-schema Event.
	 */
	async *send(sessionOrId: Session | string, text: string, options: TurnOptions = {}): AsyncGenerator<Event, Session> {
		const { system, specs } = await this.ready();
		const id = typeof sessionOrId === 'string' ? sessionOrId : sessionOrId.id;
		const session = (await this.sessions.get(id)) ?? (typeof sessionOrId === 'string' ? undefined : structuredClone(sessionOrId));
		if (!session) throw new AgentError('not_found', `No session ${id}.`);
		if (this.#busy.has(session.id)) throw new AgentError('busy', `Session ${session.id} is already running a turn.`);
		this.#busy.add(session.id);
		const cwd = await this.workingFolder(session).catch(() => this.cwd);
		const turnSystem = cwd === this.cwd ? system : `${system}\n\nThe working folder of this session is ${cwd}. File paths in tools are relative to it.`;

		let seq = 0;
		const event = (body: EventBody): Event => ({ schemaVersion: SCHEMA_VERSION, sessionId: session.id, seq: seq++, ...body }) as Event;
		const signal = options.signal ?? new AbortController().signal;
		const remembered = this.#remembered.get(session.id) ?? new Set<string>();
		this.#remembered.set(session.id, remembered);
		const usage = { inputTokens: 0, outputTokens: 0 };
		let reportedUsage = false;
		const save = async () => {
			session.updatedAt = now();
			session.title ??= titleFrom(session.messages);
			await this.sessions.save(session);
		};
		const done = (stopReason: DoneEvent['stopReason']) =>
			event({ type: 'done', stopReason, ...(reportedUsage ? { usage: { ...usage } } : {}) });

		try {
			session.messages.push({ id: newId('m'), role: 'user', content: [{ type: 'text', text }], createdAt: now() });
			await save();
			const maxSteps = this.#options.maxSteps ?? 25;

			for (let step = 0; step < maxSteps; step++) {
				if (signal.aborted) { yield done('cancelled'); return session; }
				const message: Message = { id: newId('m'), role: 'assistant', content: [], createdAt: now() };
				yield event({ type: 'message_start', messageId: message.id });

				let replyText = '';
				const calls: ToolCallPart[] = [];
				try {
					for await (const chunk of this.provider.chat({ system: turnSystem, messages: session.messages, tools: specs, model: session.model, signal })) {
						if (signal.aborted) break;
						if (chunk.type === 'text') {
							if (!chunk.delta) continue;
							replyText += chunk.delta;
							yield event({ type: 'text', delta: chunk.delta });
						} else if (chunk.type === 'tool_call') {
							const call: ToolCallPart = { type: 'tool_call', callId: chunk.callId || newId('c'), tool: chunk.tool, input: isRecord(chunk.input) ? chunk.input : {} };
							calls.push(call);
						} else if (chunk.type === 'usage') {
							usage.inputTokens += chunk.inputTokens;
							usage.outputTokens += chunk.outputTokens;
							reportedUsage = true;
						}
					}
				} catch (error) {
					if (signal.aborted) { yield done('cancelled'); return session; }
					yield event({ type: 'error', code: 'provider_error', message: errorMessage(error) });
					yield done('error');
					return session;
				}

				if (replyText) message.content.push({ type: 'text', text: replyText });
				message.content.push(...calls);
				if (message.content.length) session.messages.push(message);
				await save();
				if (signal.aborted) { yield done('cancelled'); return session; }
				if (calls.length === 0) { yield done('end'); return session; }

				const results: ToolResultPart[] = [];
				for (const call of calls) {
					const result = yield* this.#runTool(call, session.id, remembered, event, options, signal, cwd);
					results.push(result);
					yield event({ type: 'tool_result', callId: call.callId, tool: call.tool, output: result.output, isError: result.isError });
				}
				session.messages.push({ id: newId('m'), role: 'tool', content: results, createdAt: now() });
				await save();
			}
			yield done('max_steps');
			return session;
		} finally {
			this.#busy.delete(session.id);
		}
	}

	async *#runTool(
		call: ToolCallPart,
		sessionId: string,
		remembered: Set<string>,
		event: (body: EventBody) => Event,
		options: TurnOptions,
		signal: AbortSignal,
		cwd: string,
	): AsyncGenerator<Event, ToolResultPart> {
		const result = (output: string, isError: boolean): ToolResultPart => ({ type: 'tool_result', callId: call.callId, tool: call.tool, output, isError });
		const tool = this.tools.get(call.tool);
		if (!tool) {
			yield event({ type: 'tool_call', callId: call.callId, tool: call.tool, input: call.input, needsApproval: false });
			return result(`There is no tool named ${call.tool}. Available tools: ${[...this.tools.keys()].join(', ') || 'none'}.`, true);
		}

		const verdict = checkPermission(tool, this.#options.permissions ?? {}, remembered);
		yield event({ type: 'tool_call', callId: call.callId, tool: tool.name, input: call.input, needsApproval: verdict === 'ask' });

		const problems = validate(tool.input, call.input);
		if (problems.length) return result(`The input is not valid: ${problems.join('; ')}. Fix it and call the tool again.`, true);
		if (verdict === 'deny') return result(`${tool.name} is not allowed for this agent (${tool.access.join(', ')}).`, true);

		if (verdict === 'ask') {
			let summary = `${tool.name} (${tool.access.join(', ')})`;
			try {
				if (tool.summary) summary = tool.summary(call.input);
			} catch {
				// A broken summary must not hide the request; the default line is enough.
			}
			const request = { sessionId, callId: call.callId, tool: tool.name, input: call.input, access: [...tool.access], summary };
			yield event({ type: 'approval_request', ...request });
			const decision: ApprovalDecision = options.approve
				? await options.approve(request).catch(() => ({ approved: false, reason: 'the approval failed' }))
				: { approved: false, reason: 'nobody is there to approve it' };
			if (signal.aborted) return result('The turn was cancelled before the tool ran.', true);
			if (!decision.approved) {
				return result(`The user denied ${tool.name}${decision.reason ? `: ${decision.reason}` : ''}. Do not try to do the same another way; ask the user what they want.`, true);
			}
			if (decision.remember) remembered.add(tool.name);
		}

		try {
			// Approvals a tool asks for itself (delegated work) are streamed as approval_request events too, so an
			// app sees and answers them like the tool's own.
			const queue: Event[] = [];
			let wake: (() => void) | undefined;
			const approve = options.approve;
			const nested: Approver | undefined = approve
				? (request) => {
						queue.push(event({ type: 'approval_request', callId: request.callId, tool: request.tool, input: request.input, access: [...request.access], summary: request.summary } as EventBody));
						wake?.();
						return approve(request);
					}
				: undefined;
			let settled = false;
			const running = Promise.resolve()
				.then(() => tool.run(call.input, { sessionId, callId: call.callId, signal, cwd, ...(nested ? { approve: nested } : {}) }))
				.finally(() => {
					settled = true;
					wake?.();
				});
			running.catch(() => undefined);
			while (!settled || queue.length) {
				const next = queue.shift();
				if (next) {
					yield next;
					continue;
				}
				await new Promise<void>((resolve) => (wake = resolve));
				wake = undefined;
			}
			const output: ToolOutput = await running;
			return typeof output === 'string' ? result(output, false) : result(output.output, output.isError === true);
		} catch (error) {
			return result(`${tool.name} failed: ${errorMessage(error)}`, true);
		}
	}

	/** Starts an interactive session in the terminal. */
	chat(options: ChatOptions = {}): Promise<void> {
		return chat(this, options);
	}

	/** Starts the HTTP API (ai-api-schema), on this computer only by default, with a bearer token. */
	serve(options: ServeOptions = {}): Promise<AgentServer> {
		return serve(this, options);
	}

	/** Runs one task in a new session and returns the agent's last message. */
	async run(prompt: string, options: TurnOptions & { session?: Session | string } = {}): Promise<RunResult> {
		const session = options.session ?? (await this.createSession());
		const events: Event[] = [];
		const turn = this.send(session, prompt, options);
		let next = await turn.next();
		while (!next.done) {
			events.push(next.value);
			next = await turn.next();
		}
		const final = next.value;
		const last = [...final.messages].reverse().find((m) => m.role === 'assistant');
		const text = (last?.content ?? []).filter((p: Part) => p.type === 'text').map((p) => (p as { text: string }).text).join('\n');
		const doneEvent = events.at(-1) as DoneEvent;
		return { text, stopReason: doneEvent.stopReason, session: final, events };
	}
}

function projectName(name: string): string {
	const trimmed = name.trim();
	if (!trimmed || trimmed.length > 120) throw new AgentError('bad_request', 'A project name needs 1 to 120 characters.');
	return trimmed;
}

function skillTool(knowledge: Knowledge): Tool<{ name: string }> {
	return defineTool<{ name: string }>({
		name: 'skill.read',
		description: 'Reads the instructions of one of your skills. Call it before a task that matches the skill.',
		input: {
			type: 'object',
			properties: { name: { type: 'string', enum: knowledge.skills.map((s) => s.name) } },
			required: ['name'],
			additionalProperties: false,
		},
		access: ['read'],
		run: ({ name }) => {
			const skill = knowledge.skills.find((s) => s.name === name);
			return skill ? skill.body : { output: `No skill named ${name}.`, isError: true };
		},
	});
}

/** Creates an agent from a name, a provider, tools, prompts, rules and skills. */
export function createAgent(options: AgentOptions): Agent {
	return new Agent(options);
}
