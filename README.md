# ai-core

The agent engine of the [IT Kamianets AI Framework](https://ai.itkamianets.com) (AI ITKP): model
providers, tools, prompts, rules, skills, sessions, permissions and streaming. Layer **Core**.

> Status: **0.2.0**. The agent loop, providers, tools, permissions, knowledge files, terminal chat,
> one-shot runs, sessions on disk and system detection work and are tested. The MCP client and the HTTP
> API come next. Not published to npm.

Every agent built on the framework runs on `ai-core`. It sends the conversation to a model provider, runs
the tools the model asks for after checking permissions, and streams every step. It knows nothing about
Unity, Firebase or any other domain: those come as tool packages, and an agent's own prompts, rules and
skills come from the agent.

## Install

Not on npm yet (the name `ai-core` is taken there). Depend on the repository:

```bash
npm install github:IT-Kamianets/ai-core
```

Node.js 24 LTS. One runtime dependency: [`ai-api-schema`](https://github.com/IT-Kamianets/ai-api-schema).

## An agent

```ts
import { createAgent, defineTool } from 'ai-core';
import { ollama } from 'ai-ollama';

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
| `agent.chat(options?)` | Interactive session in the terminal: streamed replies, tool lines, approval prompts, `/new`, `/exit`, Ctrl+C stops a turn. |
| `agent.run(prompt, options?)` | Runs one task in a new session; returns `{ text, stopReason, session, events }`. |
| `agent.send(session, text, options?)` | One turn as an async generator of `ai-api-schema` events. The building block of `chat`, `run` and the HTTP API. |
| `agent.createSession()`, `agent.sessions` | Sessions, kept by a `SessionStore` (memory by default). |
| `FileSessionStore(folder)`, `sessionFolder(name)` | Sessions as JSON files, by default in `~/.<agent>/sessions`. |
| `detectSystem()` | The OS, CPU, GPUs with video memory (nvidia-smi, Windows, macOS, lspci), RAM and free disk of the agent host. |
| `agent.info()` | The agent's name, version, model and tools as `AgentInfo`. |
| `defineTool(definition)` | A tool: name, description, JSON Schema input, access, optional approval summary, `run`. |
| `defineProvider(definition)` | A model provider; `ai-<provider>` packages are built with it. |
| `validate(schema, value)` | The JSON Schema check used for tool inputs. |
| `ai-core/testing` | `scriptedProvider`, `textStep`, `toolStep`: test agents and tools without a model. |

`createAgent` options: `name`, `version`, `description`, `provider`, `tools`, `prompts`, `rules`,
`skills` (folders, relative to `baseDir`), `system` (extra prompt text), `cwd` (where tools work),
`permissions`, `maxSteps` (default 25), `sessions`.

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
import { defineProvider, encodeToolName, decodeToolName } from 'ai-core';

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
import { scriptedProvider, textStep, toolStep } from 'ai-core/testing';

const provider = scriptedProvider([toolStep('notes.read', { id: '7' }), textStep('It says buy milk.')]);
const agent = createAgent({ name: 'notes', provider, tools: [readNote] });
const result = await agent.run('What is in note 7?');
// provider.requests holds every request the agent sent.
```

## Security

- Privileged work runs on the agent host; every tool declares what it touches; the user approves
  privileged actions; secrets never go to the model or to apps.
- The HTTP API (next version) listens on this computer only by default.
- A security review comes before the first public release.

## Development

```bash
npm install
npm test   # builds and runs node --test; every event is validated against ai-api-schema
```

## License

MIT
