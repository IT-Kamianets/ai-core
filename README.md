# ai-core

The agent engine of the [IT Kamianets AI Framework](https://ai.itkamianets.com) (AI ITKP): model
providers, tools, prompts, rules, skills, sessions, permissions and streaming. Layer **Core**.

> Status: **0.4.1**. The agent loop, providers, tools, permissions, knowledge files, terminal chat,
> one-shot runs, sessions and projects on disk, project folders, system detection, the MCP client and the
> HTTP API work and are tested. On npm as `@wawjs/ai-core`. The security review comes before version 1.

Every agent built on the framework runs on `ai-core`. It sends the conversation to a model provider, runs
the tools the model asks for after checking permissions, and streams every step. It knows nothing about
Unity, Firebase or any other domain: those come as tool packages, and an agent's own prompts, rules and
skills come from the agent.

## Install

Not on npm yet (the name `ai-core` is taken there). Depend on the repository:

```bash
npm install @wawjs/ai-core
```

Node.js 24 LTS. Runtime dependencies: [`@wawjs/ai-api-schema`](https://github.com/IT-Kamianets/ai-api-schema) and the
official MCP client (`@modelcontextprotocol/client`).

## An agent

```ts
import { createAgent, defineTool } from '@wawjs/ai-core';
import { ollama } from '@wawjs/ai-ollama';

const readNote = defineTool({
	name: 'notes.read',
	description: 'Reads a note by id.',
	input: { type: 'object', properties: { id: { type: 'string' } }, required: ['id'] },
	access: ['read'],
	run: async ({ id }) => `note ${id}: buy milk`,
});

const agent = createAgent({
	name: 'notes',
	description: 'keeps your notes',
	provider: ollama({ model: 'auto' }),
	tools: [readNote],
	prompts: 'prompts',
	rules: 'rules',
	skills: 'skills',
});

await agent.chat(); // interactive, in the terminal
const { text } = await agent.run('What is in note 7?'); // one task
```

## API

| API | What it does |
|---|---|
| `createAgent(options)` | An agent from a name, a provider, tools, knowledge folders and a permission policy. |
| `agent.chat(options?)` | Interactive session in the terminal: streamed replies, tool lines, approval prompts, commands for sessions and projects (`/help` lists them), Ctrl+C stops a turn. Control characters in model text and approval summaries are printed as escapes (``), so they cannot hide what the user approves. |
| `agent.run(prompt, options?)` | Runs one task in a new session; returns `{ text, stopReason, session, events }`. |
| `agent.send(session, text, options?)` | One turn as an async generator of `ai-api-schema` events. The building block of `chat`, `run` and the HTTP API. |
| `agent.createSession({ title?, projectId? })`, `agent.updateSession(id, { title?, projectId? })`, `agent.deleteSession(id)`, `agent.sessions` | Sessions, kept by a `SessionStore` (memory by default). `projectId: null` takes a session out of its project. |
| `agent.createProject(name, { folder? })`, `agent.updateProject(id, { name?, folder? })`, `agent.deleteProject(id)`, `agent.listProjects()`, `agent.getProject(id)` | Projects: named groups of sessions, kept by a `ProjectStore`. Deleting a project keeps its sessions, in no project. |
| `FileSessionStore(folder)`, `FileProjectStore(folder)`, `agentFolder(name)`, `sessionFolder(name)`, `projectFolder(name)` | JSON files, by default in `~/.<agent>/sessions` and `~/.<agent>/projects`. Several instances of an agent can share the folders. Every save writes its own temporary file and renames it over the record; new folders are created `0700` and files `0600` (the agent's user only). |
| `AgentError` | A failure with an `ai-api-schema` code (`not_found`, `busy`, `bad_request`); the HTTP API answers 404, 409 or 400. |
| `mcpTools(server)` | Connects to an MCP server (stdio command or Streamable HTTP URL) and returns its tools as ai-core tools, plus `close()`. |
| `agent.serve(options?)` | Starts the HTTP API from `ai-api-schema`: 127.0.0.1 only by default, bearer token, SSE event streams, approvals from the app. |
| `detectSystem()` | The OS, CPU, GPUs with video memory (nvidia-smi, Windows, macOS, lspci), RAM and free disk of the agent host. |
| `agent.info()` | The agent's name, version, model and tools as `AgentInfo`. |
| `defineTool(definition)` | A tool: name, description, JSON Schema input, access, optional approval summary, `run(input, context)`. The context holds `sessionId`, `callId`, `signal`, `cwd` and, when someone can approve, the turn's `approve`, for tools that run privileged work of their own. |
| `defineProvider(definition)` | A model provider; `ai-<provider>` packages are built with it. |
| `validate(schema, value)` | The JSON Schema check used for tool inputs. |
| `ai-core/testing` | `scriptedProvider`, `textStep`, `toolStep`: test agents and tools without a model. |

`createAgent` options: `name`, `version`, `description`, `provider`, `tools`, `prompts`, `rules`,
`skills` (folders, relative to `baseDir`), `system` (extra prompt text), `cwd` (where tools work),
`permissions`, `maxSteps` (default 25), `sessions`, `projects`, `workspaces`.

`workspaces` is the root of project folders, usually on a server: every project then gets a folder
under it (the one asked for, or one named after the project id) and its sessions work there; tools get
that folder as `cwd`, and the system prompt names it. Without `workspaces`, every session works in `cwd`.

## How a turn runs

1. The user's message is added to the session.
2. `ai-core` sends the system prompt (core rules, the agent's prompts and rules, the list of skills), the
   conversation and the tool list to the provider, and streams its answer.
3. For every tool call: the input is checked against the tool's schema, the permission policy decides,
   the user approves when needed, and the tool runs. Results go back to the model.
4. The loop repeats until the model answers without tools, the user cancels, or `maxSteps` is reached.

Every step is an event from `ai-api-schema`: `message_start`, `text`, `tool_call`, `approval_request`,
`tool_result`, `error`, `done`. The session is saved after every step.

## Tools and permissions

Every tool declares what it touches in `access`: `read`, `write`, `delete`, `execute`, `network`,
`install`, `publish`. By default only `read` runs without asking; everything else waits for the user.

```ts
createAgent({
	// ...
	permissions: {
		autoApprove: ['read'], // the default
		deny: ['publish'], // never, even if the user would approve
		trustedTools: ['notes.write'], // these run without asking
	},
});
```

The user can answer an approval with "always" (`remember: true`) to approve that tool for the rest of the
session. Without an approver (for example in a script), tools that need approval are refused, and the
model is told why. Invalid input, unknown tools and tools that throw come back to the model as errors, so
it can fix the call.

Tool names are lowercase words separated by dots (`unity.object.create`). Model APIs allow no dots, so
providers send `encodeToolName(name)` (`unity__object__create`) and decode answers with `decodeToolName`.

## Prompts, rules and skills

Markdown files with a short header:

```markdown
---
name: scope
description: What the agent works on.
---

Only touch files in the project folder.
```

- `prompts/*.md` and `rules/*.md` go into the system prompt.
- `skills/<name>/SKILL.md`: the system prompt lists each skill's name and description, and the agent
  reads a skill with the built-in `skill.read` tool when a task matches it.
- Generic rules (say what you will change, respect denials, ask when unclear, never handle secrets) ship
  with `ai-core` as `CORE_RULES`. Keep an agent's own files about its domain.

## Write a provider

```ts
import { defineProvider, encodeToolName, decodeToolName } from '@wawjs/ai-core';

export const myProvider = (options) =>
	defineProvider({
		name: 'my-provider',
		model: options.model,
		async *chat({ system, messages, tools, model, signal }) {
			// Call the model API with encoded tool names, then yield:
			yield { type: 'text', delta: 'Hello' };
			yield { type: 'tool_call', callId: 'c_1', tool: decodeToolName('notes__read'), input: { id: '7' } };
			yield { type: 'usage', inputTokens: 120, outputTokens: 8 };
		},
		async setup(io) {
			// Optional first-run setup; ask with io.confirm() before installing or downloading.
		},
	});
```

`messages` are `ai-api-schema` messages: `user` messages with text, `assistant` messages with text and
`tool_call` parts, and `tool` messages with `tool_result` parts.

## Test an agent

```ts
import { scriptedProvider, textStep, toolStep } from '@wawjs/ai-core/testing';

const provider = scriptedProvider([toolStep('notes.read', { id: '7' }), textStep('It says buy milk.')]);
const agent = createAgent({ name: 'notes', provider, tools: [readNote] });
const result = await agent.run('What is in note 7?');
// provider.requests holds every request the agent sent.
```

## MCP servers

```ts
const unity = await mcpTools({ name: 'unity', command: 'unity', args: ['mcp'] });
const agent = createAgent({ name: 'my-agent', provider, tools: [...unity] });
// ...
await unity.close();
```

Tool names get the server's prefix (`unity.scene_read`). What a tool touches comes from its MCP
annotations: `readOnlyHint` is `read`, `destructiveHint` is `delete`, anything else is `write`, and
`openWorldHint` adds `network`. Override it with `access`, and pick tools with `include` / `exclude`.

## HTTP API for apps

```ts
const server = await agent.serve(); // { url: 'http://127.0.0.1:53011', token: '...', close() }
```

It implements `ai-api-schema` 0.2: `GET /v1/info`, `GET /v1/models` (the provider's models, from its optional `models()`), sessions (create, get, rename or move, delete), projects, `POST /v1/sessions/{id}/messages` (a
`text/event-stream` of events), approvals and cancel. Every request needs `Authorization: Bearer <token>`.
Options: `port`, `token`, `corsOrigins` (web apps allowed from a browser), `approvalTimeoutMs`. Listening
on anything but this computer needs `host` and `allowRemote: true`; pairing and remote access are still open
security questions, so keep it local until they are answered.

## Security

- Privileged work runs on the agent host; every tool declares what it touches; the user approves
  privileged actions; secrets never go to the model or to apps.
- The HTTP API listens on this computer only by default and needs a bearer token; it compares tokens in
  constant time and limits request bodies to 1 MB.
- A security review comes before the first public release.

## Development

```bash
npm install
npm test   # builds and runs node --test; every event is validated against ai-api-schema
```

## License

MIT
