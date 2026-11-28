// A small MCP server over stdio for the mcpTools tests.
import { McpServer } from '@modelcontextprotocol/server';
import { StdioServerTransport } from '@modelcontextprotocol/server/stdio';
import * as z from 'zod/v4';

const server = new McpServer({ name: 'test-server', version: '1.0.0' });
server.registerTool(
	'readNote',
	{ description: 'Reads a note by id.', inputSchema: z.object({ id: z.string() }), annotations: { readOnlyHint: true } },
	async ({ id }) => ({ content: [{ type: 'text', text: `note ${id}: buy milk` }] }),
);
server.registerTool(
	'delete_note',
	{ description: 'Deletes a note.', inputSchema: z.object({ id: z.string() }), annotations: { destructiveHint: true } },
	async ({ id }) => ({ content: [{ type: 'text', text: `no note ${id}` }], isError: true }),
);
server.registerTool(
	'fetch-page',
	{ description: 'Fetches a page.', inputSchema: z.object({ url: z.string() }), annotations: { openWorldHint: true } },
	async () => ({ content: [{ type: 'text', text: 'page' }] }),
);
await server.connect(new StdioServerTransport());
