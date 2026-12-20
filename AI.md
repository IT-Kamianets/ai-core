# AI usage guide for @wawjs/ai-core

Context for Codex, Claude Code, Cursor and other coding agents in a project that depends on `@wawjs/ai-core`
(Node.js 24, ESM, TypeScript).

## What it is

The agent engine of the IT Kamianets AI Framework (AI ITKP). It sends a conversation to a model provider, runs the
tools the model asks for after checking permissions, streams every step as events, and keeps sessions and projects.
It holds no domain logic: Unity, Firebase and the like come as tool packages, and an agent's prompts, rules and
skills come from the agent. Model access comes from a provider package (`@wawjs/ai-anthropic`, `@wawjs/ai-ollama`).

## Agent instructions

Copy these notes into the project's `AGENTS.md` or `CLAUDE.md`:

```md
- This project builds an agent on `@wawjs/ai-core`. Import from `@wawjs/ai-core`; tests import from
  `@wawjs/ai-core/testing`.
- Create an agent with `createAgent({ name, provider, tools, prompts, rules, skills, permissions })`. Run it with
  `agent.chat()` (terminal), `agent.run(prompt)` (one task) or `agent.serve()` (HTTP API for apps).
- Define every tool with `defineTool({ name, description, input, access, run })`. Names are lowercase words
  separated by dots (`notes.read`). `input` is a JSON Schema; `access` lists what the tool touches (`read`, `write`,
  `delete`, `execute`, `network`, `install`, `publish`). Declare it truthfully: only `read` runs without asking.
- Never run a privileged action outside a tool, and never pass secrets to the model or to apps.
- Write a provider with `defineProvider`; send tool names to the model API with `encodeToolName` and decode answers
  with `decodeToolName` (model APIs allow no dots).
- Test agents without a model: `scriptedProvider([toolStep(...), textStep(...)])` from `@wawjs/ai-core/testing`.
- Types of the HTTP API (`Event`, `Session`, `Message`, ...) are re-exported from `@wawjs/ai-api-schema`.
```

## Public API

| API | Use |
|---|---|
| `createAgent(options)`, `Agent` | An agent. Options: `name`, `version`, `description`, `provider`, `tools`, `prompts`, `rules`, `skills` (folders relative to `baseDir`), `system`, `cwd`, `permissions`, `maxSteps` (25), `sessions`, `projects`, `workspaces`. |
| `agent.run(prompt, options?)` | One task in a new session: `{ text, stopReason, session, events }`. |
| `agent.chat(options?)` | Interactive terminal session (`/help` lists its commands). |
| `agent.send(session, text, options?)` | One turn as an async generator of `ai-api-schema` events; the base of `run`, `chat` and the HTTP API. |
| `agent.createSession`, `updateSession`, `deleteSession`, `sessions` | Sessions. `projectId: null` takes a session out of its project. |
| `agent.createProject`, `updateProject`, `deleteProject`, `listProjects`, `getProject` | Projects (named groups of sessions). Deleting one keeps its sessions. |
| `agent.serve(options?)` | The HTTP API: `{ url, token, close() }`. Options: `port`, `token`, `corsOrigins`, `approvalTimeoutMs`, `host`, `allowRemote`. |
| `agent.info()` | Name, version, model and tools as `AgentInfo`. |
| `defineTool`, `encodeToolName`, `decodeToolName` | Tools and the model-safe tool name encoding. `run(input, context)` gets `sessionId`, `callId`, `signal`, `cwd` and the turn's `approve` when there is one. |
| `defineProvider` | A model provider: `name`, `model`, `chat()` async generator yielding `text`, `tool_call` and `usage` chunks, optional `setup(io)` and `models()`. |
| `validate(schema, value)` | The JSON Schema check used for tool inputs. |
| `checkPermission`, `PermissionPolicy` | Decide allow, ask or deny. Policy: `autoApprove` (default `['read']`), `deny`, `trustedTools`. |
| `loadKnowledge`, `parseMarkdown`, `buildSystemPrompt`, `CORE_RULES` | Prompts, rules and skills as Markdown files with a short header (`name`, `description`). |
| `MemorySessionStore`, `MemoryProjectStore`, `FileSessionStore`, `FileProjectStore`, `agentFolder`, `sessionFolder`, `projectFolder` | Storage. File stores keep one JSON file per record, atomic writes, `0700` folders and `0600` files, by default in `~/.<agent>/sessions` and `~/.<agent>/projects`. |
| `mcpTools(server)` | Connects to an MCP server (stdio or Streamable HTTP) and returns its tools plus `close()`. Tool names get the server prefix; access comes from MCP annotations and can be overridden with `access`, `include` and `exclude`. |
| `detectSystem()` | OS, CPU, GPUs, RAM and free disk of the agent host. |
| `AgentError` | A failure with an `ai-api-schema` code; the HTTP API maps it to 404, 409 or 400. |
| `@wawjs/ai-core/testing` | `scriptedProvider`, `textStep`, `toolStep`. |

## How a turn runs

The user message is saved, the system prompt (core rules, the agent's prompts and rules, the skill list), the
conversation and the tool list go to the provider, and its answer streams back. For each tool call the input is
checked against the schema, the permission policy decides, the user approves when needed, and the tool runs. The
loop ends when the model answers without tools, the user cancels, or `maxSteps` is reached. Events are
`message_start`, `text`, `tool_call`, `approval_request`, `tool_result`, `error`, `done`.

## Traps

- Without an approver (a script, a test) every tool that needs approval is refused and the model is told why.
- `maxSteps` ends a turn with `stopReason: "max_steps"`; check it in `run` results.
- `agent.serve()` listens on 127.0.0.1 with a bearer token. Listening elsewhere needs both `host` and
  `allowRemote: true`; keep it local. Pairing and remote access are open security questions of the framework.
- Request bodies over 1 MB are refused; tokens are compared in constant time.
- Control characters in model text and approval summaries are printed as escapes in the terminal; do not undo that.
- With `workspaces` set, each project gets its own folder and its sessions use it as `cwd`; without it every
  session works in `cwd`.
- ESM only. The package is `0.x`: a minor release may break (see `BREAKING.md`).

## Boundaries

- Schemas and types: `@wawjs/ai-api-schema` (this package implements it; change the schema first).
- Providers: `@wawjs/ai-anthropic`, `@wawjs/ai-ollama`.
- This package is only an MCP client; it serves no MCP.
