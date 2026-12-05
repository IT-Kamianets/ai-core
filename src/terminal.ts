import { createInterface } from 'node:readline';
import type { Readable, Writable } from 'node:stream';
import type { Event, Session } from '@wawjs/ai-api-schema';
import type { Agent } from './agent.js';
import type { ApprovalDecision, ApprovalRequest } from './permissions.js';

export interface ChatOptions {
	input?: Readable;
	output?: Writable;
	/** Continue this session instead of starting a new one. */
	session?: Session | string;
	/** Start in this project: new sessions go into it. */
	projectId?: string;
	/** ANSI colors. Default: when the output is a terminal. */
	color?: boolean;
	/** Printed before the first prompt. */
	greeting?: string;
}

const HELP = 'Type /help for commands. Ctrl+C stops the running turn.';

const COMMANDS = `Commands:
  /new                 a new session (in the current project)
  /sessions            list sessions; /resume <number|id> continues one
  /title <text>        rename this session
  /delete              delete this session and start a new one
  /projects            list projects
  /project <number|name>  work in a project (a new name creates it); /project none leaves it
  /move <number|name|none>  move this session to a project
  /exit                quit`;

/** Reads lines from a stream one at a time, whether it is a terminal or a pipe. */
function lineReader(input: Readable, output: Writable) {
	const rl = createInterface({ input, output, terminal: (input as { isTTY?: boolean }).isTTY === true });
	const queue: string[] = [];
	const waiting: Array<(line: string | null) => void> = [];
	let closed = false;
	rl.on('line', (line) => (waiting.length ? waiting.shift()!(line) : queue.push(line)));
	rl.on('close', () => {
		closed = true;
		while (waiting.length) waiting.shift()!(null);
	});
	return {
		rl,
		next(): Promise<string | null> {
			if (queue.length) return Promise.resolve(queue.shift()!);
			if (closed) return Promise.resolve(null);
			return new Promise((resolve) => waiting.push(resolve));
		},
		close: () => rl.close(),
	};
}

/**
 * Text from the model or a tool with its control characters shown as escapes (\x1b), so it cannot move
 * the cursor, hide or recolor text, or rewrite what an approval prompt shows. Line breaks and tabs stay.
 */
const printable = (text: string) =>
	text.replace(/\r\n/g, '\n').replace(/[\x00-\x08\x0b-\x1f\x7f-\x9f]/g, (c) => `\\x${c.charCodeAt(0).toString(16).padStart(2, '0')}`);

const oneLine = (text: string, max = 100) => {
	const line = printable(text).replace(/\s+/g, ' ').trim();
	return line.length > max ? `${line.slice(0, max - 3)}...` : line;
};

/** An interactive session in the terminal: streamed replies, tool lines and approval prompts. */
export async function chat(agent: Agent, options: ChatOptions = {}): Promise<void> {
	const input = options.input ?? process.stdin;
	const output = options.output ?? process.stdout;
	const color = options.color ?? (output as { isTTY?: boolean }).isTTY === true;
	const paint = (code: string) => (text: string) => (color ? `\x1b[${code}m${text}\x1b[0m` : text);
	const dim = paint('2');
	const red = paint('31');
	const yellow = paint('33');
	const write = (text: string) => output.write(text);

	const lines = lineReader(input, output);
	let projectId = options.projectId;
	let session: Session | string = options.session ?? (await agent.createSession(projectId ? { projectId } : {}));
	const sessionId = () => (typeof session === 'string' ? session : session.id);
	/** The last list shown, so /resume 2 and /project 2 refer to what the user just saw. */
	let listed: { sessions: string[]; projects: string[] } = { sessions: [], projects: [] };

	const findProject = async (ref: string) => {
		const projects = await agent.listProjects();
		const byNumber = /^\d+$/.test(ref) ? listed.projects[Number(ref) - 1] : undefined;
		return projects.find((p) => p.id === (byNumber ?? ref)) ?? projects.find((p) => p.name.toLowerCase() === ref.toLowerCase());
	};

	async function command(text: string): Promise<void> {
		const [name, ...rest] = text.split(/\s+/);
		const arg = rest.join(' ').trim();
		switch (name) {
			case '/help':
				write(`${COMMANDS}\n`);
				return;
			case '/new':
				session = await agent.createSession(projectId ? { projectId } : {});
				write(dim('New session.\n'));
				return;
			case '/sessions': {
				const sessions = (await agent.sessions.list()).filter((s) => !projectId || s.projectId === projectId);
				listed.sessions = sessions.map((s) => s.id);
				if (!sessions.length) return void write(dim('No sessions yet.\n'));
				sessions.forEach((s, i) => {
					const mark = s.id === sessionId() ? '*' : ' ';
					write(`${mark}${String(i + 1).padStart(3)}  ${s.title ?? '(untitled)'}  ${dim(`${s.messageCount} messages, ${s.updatedAt.slice(0, 16).replace('T', ' ')}, ${s.id}`)}\n`);
				});
				return;
			}
			case '/resume': {
				if (!arg) throw new Error('Say which session: /resume <number|id>. /sessions lists them.');
				const id = /^\d+$/.test(arg) ? listed.sessions[Number(arg) - 1] : arg;
				const found = id && (await agent.sessions.get(id));
				if (!found) throw new Error(`No session ${arg}.`);
				session = found.id;
				write(dim(`Continuing "${found.title ?? found.id}" (${found.messages.length} messages).\n`));
				return;
			}
			case '/title': {
				if (!arg) throw new Error('Give the new title: /title <text>.');
				await agent.updateSession(sessionId(), { title: arg });
				write(dim('Renamed.\n'));
				return;
			}
			case '/delete': {
				await agent.deleteSession(sessionId()).catch((error) => {
					// A new session that has no messages yet may never have been saved by a custom store.
					if (!(error instanceof Error && /^No session/.test(error.message))) throw error;
				});
				session = await agent.createSession(projectId ? { projectId } : {});
				write(dim('Deleted; this is a new session.\n'));
				return;
			}
			case '/projects': {
				const projects = await agent.listProjects();
				listed.projects = projects.map((p) => p.id);
				if (!projects.length) return void write(dim('No projects yet. /project <name> creates one.\n'));
				projects.forEach((p, i) => {
					const mark = p.id === projectId ? '*' : ' ';
					write(`${mark}${String(i + 1).padStart(3)}  ${p.name}  ${dim(`${p.sessionCount} sessions${p.folder ? `, ${p.folder}` : ''}, ${p.id}`)}\n`);
				});
				return;
			}
			case '/project': {
				if (!arg) {
					const current = projectId && (await findProject(projectId));
					return void write(current ? `${current.name}\n` : dim('No project. /project <name> picks or creates one.\n'));
				}
				if (arg === 'none') {
					projectId = undefined;
					write(dim('No project; new sessions are in no project.\n'));
					return;
				}
				const found = await findProject(arg);
				const project = found ?? (await agent.createProject(arg));
				projectId = project.id;
				session = await agent.createSession({ projectId });
				write(dim(`${found ? 'Project' : 'New project'} "${project.name}"; a new session in it.\n`));
				return;
			}
			case '/move': {
				if (!arg) throw new Error('Say where: /move <number|name|none>.');
				if (arg === 'none') {
					await agent.updateSession(sessionId(), { projectId: null });
					return void write(dim('This session is now in no project.\n'));
				}
				const project = await findProject(arg);
				if (!project) throw new Error(`No project ${arg}. /projects lists them; /project <name> creates one.`);
				await agent.updateSession(sessionId(), { projectId: project.id });
				write(dim(`Moved to "${project.name}".\n`));
				return;
			}
			default:
				write(`${COMMANDS}\n`);
		}
	}
	let running: AbortController | undefined;
	lines.rl.on('SIGINT', () => (running ? running.abort() : lines.close()));

	const approve = async (request: ApprovalRequest): Promise<ApprovalDecision> => {
		write(`${yellow(`  ${printable(request.summary)}`)}\n  approve? [y/N/a = always this session] `);
		const answer = ((await lines.next()) ?? '').trim().toLowerCase();
		if (answer === 'a' || answer === 'always') return { approved: true, remember: true };
		if (answer === 'y' || answer === 'yes') return { approved: true };
		return { approved: false };
	};

	write(`${options.greeting ?? `${agent.name}${agent.description ? `: ${agent.description}` : ''}`}\n${dim(HELP)}\n`);
	for (;;) {
		write('\n> ');
		const line = await lines.next();
		if (line === null) break;
		const text = line.trim();
		if (!text) continue;
		if (text === '/exit' || text === '/quit') break;
		if (text.startsWith('/')) {
			try {
				await command(text);
			} catch (error) {
				write(red(`${error instanceof Error ? error.message : String(error)}\n`));
			}
			continue;
		}

		running = new AbortController();
		let midLine = false;
		const newline = () => {
			if (midLine) write('\n');
			midLine = false;
		};
		try {
			for await (const event of agent.send(session, text, { approve, signal: running.signal }) as AsyncIterable<Event>) {
				switch (event.type) {
					case 'text':
						write(printable(event.delta));
						midLine = !event.delta.endsWith('\n');
						break;
					case 'tool_call':
						newline();
						write(dim(`  ${event.tool} ${oneLine(JSON.stringify(event.input), 80)}\n`));
						break;
					case 'tool_result':
						if (event.isError) write(red(`  ! ${oneLine(event.output)}\n`));
						break;
					case 'error':
						newline();
						write(red(`Error: ${printable(event.message)}\n`));
						break;
					case 'done':
						newline();
						if (event.stopReason === 'cancelled') write(dim('Stopped.\n'));
						if (event.stopReason === 'max_steps') write(dim('Stopped after too many steps; say how to continue.\n'));
						break;
					default:
						break;
				}
			}
		} catch (error) {
			newline();
			write(red(`Error: ${error instanceof Error ? error.message : String(error)}\n`));
		} finally {
			running = undefined;
		}
		if (typeof session !== 'string') session = session.id;
	}
	lines.close();
}
