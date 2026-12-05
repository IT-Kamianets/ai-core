import type { Access } from '@wawjs/ai-api-schema';
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { StdioClientTransport } from '@modelcontextprotocol/client/stdio';
import type { JsonSchema } from './json-schema.js';
import { defineTool, type Tool, type ToolOutput } from './tool.js';

/** An MCP tool as the server lists it. */
export interface McpToolInfo {
	name: string;
	description?: string;
	inputSchema?: Record<string, unknown>;
	annotations?: { readOnlyHint?: boolean; destructiveHint?: boolean; openWorldHint?: boolean; title?: string };
}

export interface McpServerOptions {
	/** Prefix for the tool names: `unity` turns the server's `scene_read` into `unity.scene_read`. */
	name: string;
	/** Start the server as a process and talk over stdio... */
	command?: string;
	args?: string[];
	env?: Record<string, string>;
	cwd?: string;
	/** ...or connect to it over Streamable HTTP. */
	url?: string;
	headers?: Record<string, string>;
	/** Only these server tools (server names). */
	include?: string[];
	exclude?: string[];
	/**
	 * What each tool touches. Default from the server's annotations: readOnlyHint is read,
	 * destructiveHint is delete, anything else is write; openWorldHint adds network.
	 */
	access?: Access[] | ((tool: McpToolInfo) => Access[]);
	/** Milliseconds a tool call may take. Default 120000. */
	timeoutMs?: number;
}

/** The tools of one MCP server, plus `close()` to disconnect. Spread it into createAgent's tools. */
export type McpToolset = Tool[] & {
	close(): Promise<void>;
	readonly server: string;
};

/** Default access from MCP tool annotations. */
export function accessFromAnnotations(tool: McpToolInfo): Access[] {
	const a = tool.annotations ?? {};
	const access: Access[] = a.readOnlyHint ? ['read'] : a.destructiveHint ? ['delete'] : ['write'];
	if (a.openWorldHint) access.push('network');
	return access;
}

/** A framework tool name from a server name and an MCP tool name. */
export function mcpToolName(prefix: string, name: string): string {
	const part = (s: string) =>
		s
			.replace(/([a-z0-9])([A-Z])/g, '$1_$2')
			.toLowerCase()
			.replace(/[^a-z0-9_-]+/g, '_')
			.replace(/_+/g, '_')
			.replace(/^[^a-z]+/, '')
			.replace(/_+$/, '') || 'tool';
	return `${part(prefix)}.${part(name)}`.slice(0, 64);
}

/** Turns an MCP tool result into text for the model. */
export function resultText(result: { content?: unknown[]; structuredContent?: unknown; isError?: boolean }): ToolOutput {
	const parts: string[] = [];
	for (const block of (result.content ?? []) as Array<Record<string, any>>) {
		if (block.type === 'text') parts.push(String(block.text));
		else if (block.type === 'image' || block.type === 'audio') parts.push(`[${block.type}: ${block.mimeType ?? 'data'}]`);
		else if (block.type === 'resource_link') parts.push(`[link: ${block.name ?? ''} ${block.uri ?? ''}]`.trim());
		else if (block.type === 'resource') parts.push(block.resource?.text ?? `[resource: ${block.resource?.uri ?? ''}]`);
	}
	if (!parts.length && result.structuredContent !== undefined) parts.push(JSON.stringify(result.structuredContent));
	const output = parts.join('\n') || '(no output)';
	return result.isError ? { output, isError: true } : output;
}

/**
 * Connects to an MCP server and returns its tools as ai-core tools. The agent is only an MCP client;
 * it serves no MCP itself.
 */
export async function mcpTools(options: McpServerOptions): Promise<McpToolset> {
	if (!options.command === !options.url) throw new Error(`mcpTools ${options.name}: give either command or url`);
	const client = new Client({ name: 'ai-core', version: '0.3.0' });
	const transport = options.command
		? new StdioClientTransport({
				command: options.command,
				args: options.args ?? [],
				...(options.env ? { env: { ...(process.env as Record<string, string>), ...options.env } } : {}),
				...(options.cwd ? { cwd: options.cwd } : {}),
				stderr: 'ignore',
			})
		: new StreamableHTTPClientTransport(new URL(options.url!), options.headers ? { requestInit: { headers: options.headers } } : undefined);
	await client.connect(transport);

	const listed: McpToolInfo[] = [];
	let cursor: string | undefined;
	do {
		const page = await client.listTools(cursor ? { cursor } : undefined);
		listed.push(...(page.tools as McpToolInfo[]));
		cursor = page.nextCursor;
	} while (cursor);

	const timeout = options.timeoutMs ?? 120_000;
	const tools: Tool[] = [];
	const seen = new Set<string>();
	for (const info of listed) {
		if (options.include && !options.include.includes(info.name)) continue;
		if (options.exclude?.includes(info.name)) continue;
		const name = mcpToolName(options.name, info.name);
		if (seen.has(name)) continue;
		seen.add(name);
		const access = typeof options.access === 'function' ? options.access(info) : (options.access ?? accessFromAnnotations(info));
		const schema = { type: 'object', ...(info.inputSchema ?? {}) } as JsonSchema;
		tools.push(
			defineTool({
				name,
				description: info.description?.trim() || info.annotations?.title || `${info.name} from the ${options.name} MCP server`,
				input: schema,
				access,
				// The whole input: the user approves exactly what the server will get.
				summary: (input) => `${options.name}: ${info.name} ${JSON.stringify(input)}`,
				run: async (input, context) => resultText(await client.callTool({ name: info.name, arguments: input }, { signal: context.signal, timeout })),
			}),
		);
	}

	return Object.assign(tools, { server: options.name, close: () => client.close() });
}
