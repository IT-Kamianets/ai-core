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
	/** ANSI colors. Default: when the output is a terminal. */
	color?: boolean;
	/** Printed before the first prompt. */
	greeting?: string;
}

const HELP = 'Commands: /new starts a new session, /exit quits. Ctrl+C stops the running turn.';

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

const oneLine = (text: string, max = 100) => {
	const line = text.replace(/\s+/g, ' ').trim();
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
	let session: Session | string = options.session ?? (await agent.createSession());
	let running: AbortController | undefined;
	lines.rl.on('SIGINT', () => (running ? running.abort() : lines.close()));

	const approve = async (request: ApprovalRequest): Promise<ApprovalDecision> => {
		write(`${yellow(`  ${request.summary}`)}\n  approve? [y/N/a = always this session] `);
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
		if (text === '/help') {
			write(`${HELP}\n`);
			continue;
		}
		if (text === '/new') {
			session = await agent.createSession();
			write(dim('New session.\n'));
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
						write(event.delta);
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
						write(red(`Error: ${event.message}\n`));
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
