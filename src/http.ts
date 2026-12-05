import { randomBytes, timingSafeEqual } from 'node:crypto';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { ErrorCode, Event } from '@wawjs/ai-api-schema';
import { SCHEMA_VERSION, schemas } from '@wawjs/ai-api-schema';
import type { Agent } from './agent.js';
import { AgentError } from './errors.js';
import { validate, type JsonSchema } from './json-schema.js';
import type { ApprovalDecision, ApprovalRequest } from './permissions.js';

export interface ServeOptions {
	/** Default 127.0.0.1: this computer only. */
	host?: string;
	/** Default 0: any free port. */
	port?: number;
	/** The bearer token apps must send. Default: a new random token, returned by serve(). */
	token?: string;
	/** Listening on anything but this computer needs this set to true. */
	allowRemote?: boolean;
	/** Origins of web apps allowed to call the API from a browser. */
	corsOrigins?: string[];
	/** How long a tool waits for an app to approve it before it is denied. Default 10 minutes. */
	approvalTimeoutMs?: number;
}

export interface AgentServer {
	url: string;
	port: number;
	token: string;
	close(): Promise<void>;
}

const LOOPBACK = new Set(['127.0.0.1', '::1', 'localhost']);
const MAX_BODY = 1024 * 1024;

const requestSchemas = schemas['requests.json'].$defs as unknown as Record<string, JsonSchema>;
const approvalSchema = schemas['approval.json'] as unknown as JsonSchema;

class HttpError extends Error {
	constructor(
		readonly status: number,
		readonly code: ErrorCode,
		message: string,
	) {
		super(message);
	}
}

function sameToken(given: string, expected: string): boolean {
	const a = Buffer.from(given);
	const b = Buffer.from(expected);
	return a.length === b.length && timingSafeEqual(a, b);
}

async function readJson(req: IncomingMessage, schema: JsonSchema): Promise<any> {
	let size = 0;
	const chunks: Buffer[] = [];
	for await (const chunk of req) {
		size += (chunk as Buffer).length;
		if (size > MAX_BODY) throw new HttpError(413, 'bad_request', 'The request body is larger than 1 MB.');
		chunks.push(chunk as Buffer);
	}
	const text = Buffer.concat(chunks).toString('utf8').trim();
	let body: unknown = {};
	if (text) {
		try {
			body = JSON.parse(text);
		} catch {
			throw new HttpError(400, 'bad_request', 'The request body is not valid JSON.');
		}
	}
	const problems = validate(schema, body, 'body');
	if (problems.length) throw new HttpError(400, 'bad_request', problems.join('; '));
	return body;
}

/**
 * Serves the agent's HTTP API (ai-api-schema) so apps on this computer, or elsewhere when allowed,
 * can drive it. Every request needs `Authorization: Bearer <token>`.
 */
export async function serve(agent: Agent, options: ServeOptions = {}): Promise<AgentServer> {
	const host = options.host ?? '127.0.0.1';
	if (!LOOPBACK.has(host) && !options.allowRemote) {
		throw new Error(`serve: listening on ${host} exposes the agent to the network; pass allowRemote: true if you mean it`);
	}
	const token = options.token ?? randomBytes(24).toString('base64url');
	const approvalTimeout = options.approvalTimeoutMs ?? 10 * 60_000;
	const running = new Map<string, AbortController>();
	/** Waiting approvals by session and call id: call ids come from the model and are unique only within a session. */
	const pending = new Map<string, (d: ApprovalDecision) => void>();
	const pendingKey = (sessionId: string, callId: string) => JSON.stringify([sessionId, callId]);

	const send = (res: ServerResponse, status: number, body?: unknown) => {
		if (body === undefined) {
			res.writeHead(status).end();
			return;
		}
		res.writeHead(status, { 'content-type': 'application/json; charset=utf-8' }).end(JSON.stringify(body));
	};
	const fail = (res: ServerResponse, error: HttpError) =>
		send(res, error.status, { schemaVersion: SCHEMA_VERSION, error: { code: error.code, message: error.message } });

	const getSession = async (id: string) => {
		const session = await agent.sessions.get(id);
		if (!session) throw new HttpError(404, 'not_found', `No session ${id}.`);
		return session;
	};

	async function stream(req: IncomingMessage, res: ServerResponse, sessionId: string) {
		const { text } = await readJson(req, requestSchemas.SendMessageRequest);
		await getSession(sessionId);
		if (running.has(sessionId)) throw new HttpError(409, 'busy', `Session ${sessionId} is already running a turn.`);
		const controller = new AbortController();
		running.set(sessionId, controller);
		res.on('close', () => {
			if (!res.writableEnded) controller.abort();
		});
		res.writeHead(200, { 'content-type': 'text/event-stream; charset=utf-8', 'cache-control': 'no-cache', connection: 'keep-alive' });
		const approve = (request: ApprovalRequest) =>
			new Promise<ApprovalDecision>((resolve) => {
				const key = pendingKey(sessionId, request.callId);
				const onAbort = () => done({ approved: false, reason: 'the turn was cancelled' });
				const timer = setTimeout(() => done({ approved: false, reason: 'nobody approved it in time' }), approvalTimeout);
				const done = (decision: ApprovalDecision) => {
					clearTimeout(timer);
					controller.signal.removeEventListener('abort', onAbort);
					if (pending.get(key) === done) pending.delete(key);
					resolve(decision);
				};
				pending.set(key, done);
				controller.signal.addEventListener('abort', onAbort, { once: true });
			});
		try {
			for await (const event of agent.send(sessionId, text, { approve, signal: controller.signal }) as AsyncIterable<Event>) {
				res.write(`data: ${JSON.stringify(event)}\n\n`);
			}
		} finally {
			running.delete(sessionId);
			res.end();
		}
	}

	const server = createServer(async (req, res) => {
		const origin = req.headers.origin;
		if (origin && options.corsOrigins?.includes(origin)) {
			res.setHeader('access-control-allow-origin', origin);
			res.setHeader('vary', 'origin');
			res.setHeader('access-control-allow-headers', 'authorization, content-type');
			res.setHeader('access-control-allow-methods', 'GET, POST, PATCH, DELETE, OPTIONS');
		}
		if (req.method === 'OPTIONS') return send(res, 204);
		try {
			const auth = req.headers.authorization ?? '';
			if (!auth.startsWith('Bearer ') || !sameToken(auth.slice(7), token)) {
				throw new HttpError(401, 'unauthorized', 'Send the agent token as "Authorization: Bearer <token>".');
			}
			const path = new URL(req.url ?? '/', 'http://agent').pathname.replace(/\/+$/, '');
			let parts: string[];
			try {
				parts = path.split('/').filter(Boolean).map(decodeURIComponent);
			} catch {
				throw new HttpError(400, 'bad_request', 'The request path is not valid.');
			}
			if (parts[0] !== 'v1') throw new HttpError(404, 'not_found', `No route ${req.method} ${path}.`);
			const [, resource, id, action] = parts;

			if (req.method === 'GET' && resource === 'info' && !id) return send(res, 200, await agent.info());
			if (req.method === 'GET' && resource === 'models' && !id) return send(res, 200, await agent.models());
			if (resource === 'sessions' && !id) {
				if (req.method === 'GET') return send(res, 200, { schemaVersion: SCHEMA_VERSION, sessions: await agent.sessions.list() });
				if (req.method === 'POST') {
					const body = await readJson(req, requestSchemas.CreateSessionRequest);
					return send(res, 201, await agent.createSession(body));
				}
			}
			if (resource === 'sessions' && id && !action) {
				if (req.method === 'GET') return send(res, 200, await getSession(id));
				if (req.method === 'PATCH') {
					const body = await readJson(req, requestSchemas.UpdateSessionRequest);
					return send(res, 200, await agent.updateSession(id, body));
				}
				if (req.method === 'DELETE') {
					await agent.deleteSession(id);
					return send(res, 204);
				}
			}
			if (resource === 'projects' && !id) {
				if (req.method === 'GET') return send(res, 200, { schemaVersion: SCHEMA_VERSION, projects: await agent.listProjects() });
				if (req.method === 'POST') {
					const body = await readJson(req, requestSchemas.CreateProjectRequest);
					return send(res, 201, await agent.createProject(body.name, { folder: body.folder }));
				}
			}
			if (resource === 'projects' && id && !action) {
				if (req.method === 'GET') return send(res, 200, await agent.getProject(id));
				if (req.method === 'PATCH') {
					const body = await readJson(req, requestSchemas.UpdateProjectRequest);
					return send(res, 200, await agent.updateProject(id, body));
				}
				if (req.method === 'DELETE') {
					await agent.deleteProject(id);
					return send(res, 204);
				}
			}
			if (resource === 'sessions' && id && req.method === 'POST') {
				if (action === 'messages') return await stream(req, res, id);
				if (action === 'approvals') {
					const body = await readJson(req, approvalSchema);
					const resolveApproval = pending.get(pendingKey(id, body.callId));
					if (!resolveApproval) throw new HttpError(404, 'not_found', `No tool call ${body.callId} is waiting for approval.`);
					resolveApproval({ approved: body.approved, remember: body.remember, reason: body.reason });
					return send(res, 204);
				}
				if (action === 'cancel') {
					await getSession(id);
					running.get(id)?.abort();
					return send(res, 204);
				}
			}
			throw new HttpError(404, 'not_found', `No route ${req.method} ${path}.`);
		} catch (error) {
			if (res.headersSent) {
				res.end();
				return;
			}
			if (error instanceof HttpError) return fail(res, error);
			if (error instanceof AgentError) {
				const status = { not_found: 404, busy: 409, bad_request: 400 }[error.code];
				return fail(res, new HttpError(status, error.code, error.message));
			}
			return fail(res, new HttpError(500, 'internal', error instanceof Error ? error.message : String(error)));
		}
	});

	await new Promise<void>((resolve, reject) => {
		server.once('error', reject);
		server.listen(options.port ?? 0, host, () => resolve());
	});
	const port = (server.address() as AddressInfo).port;
	const shownHost = host.includes(':') ? `[${host}]` : host;
	return {
		url: `http://${shownHost}:${port}`,
		port,
		token,
		close: () =>
			new Promise<void>((resolve) => {
				for (const controller of running.values()) controller.abort();
				server.closeAllConnections();
				server.close(() => resolve());
			}),
	};
}
