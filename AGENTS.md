# Agent Guide: ai-core

`ai-core` is the **Core** package of the IT Kamianets AI Framework (AI ITKP):
The agent engine: model providers, tools, prompts, rules, skills, sessions, permissions and an HTTP API with streaming.

The framework documentation is the source of truth for what this package does:

- Package page: https://ai.itkamianets.com/packages/ai-core
- All packages, as Markdown for agents: https://ai.itkamianets.com/packages.md
- Architecture: https://ai.itkamianets.com/docs/architecture
- Security: https://ai.itkamianets.com/docs/security

Status: 0.4.2 (adds `GET /v1/models` and the optional provider `models()`). The agent loop, providers, tools, permissions, knowledge files, terminal chat (with session and
project commands), one-shot runs, sessions and projects on disk, project folders under `workspaces`, system detection, the MCP client and the HTTP API work; `README.md` documents the API.

## Source map

| File | What it holds |
|---|---|
| `src/agent.ts` | `Agent`, `createAgent`: the turn loop (`send`), `run`, `chat`, `info`, sessions, approvals. |
| `src/tool.ts` | `defineTool`, tool name rules, `encodeToolName` / `decodeToolName`. |
| `src/provider.ts` | `defineProvider` and the provider contract (`ProviderRequest`, `ProviderChunk`, `SetupIO`). |
| `src/permissions.ts` | `checkPermission`: allow, ask or deny from the tool's access and the policy. |
| `src/knowledge.ts` | Markdown prompts, rules and skills; `CORE_RULES`; `buildSystemPrompt`. |
| `src/session.ts` | Session helpers, `SessionStore`, `ProjectStore`, `MemorySessionStore`, `MemoryProjectStore`. |
| `src/file-sessions.ts` | `FileSessionStore`, `FileProjectStore` (one JSON file per record, atomic writes), `agentFolder`, `sessionFolder`, `projectFolder`. |
| `src/errors.ts` | `AgentError`: failures with an ai-api-schema code, mapped to HTTP statuses. |
| `src/system.ts` | `detectSystem`: OS, CPU, GPUs, RAM, disk; external commands are injectable for tests. |
| `src/mcp.ts` | `mcpTools`: MCP client (stdio, Streamable HTTP) on `@modelcontextprotocol/client` v2; names and access from annotations. |
| `src/http.ts` | `serve`: the ai-api-schema HTTP API on `node:http`; token, SSE, approvals, cancel, CORS. |
| `src/terminal.ts` | `chat`: the interactive terminal session. |
| `src/json-schema.ts` | `validate`: the tool input check (no validator dependency). |
| `src/testing.ts` | `ai-core/testing`: `scriptedProvider`, `textStep`, `toolStep`. |

## Stack and commands

- Node.js 24 LTS, TypeScript 7, ESM only, as few runtime dependencies as possible.
- `npm test` builds `src/` to `dist/` and runs `node --test` on `test/**/*.test.js`. Tests import from `dist/`.
- CI (`.github/workflows/ci.yml`) runs `npm test` on every push to `master` and on pull requests.
- Published to npm as `@wawjs/ai-core` when the owner asks for a release; no tags or GitHub releases.
  Depend on framework packages through npm ranges (`"@wawjs/ai-api-schema": "^0.2.0"`).
- Tests validate every event and session against `ai-api-schema` with Ajv (`test/helpers.js`).

## Framework rules

- Layers, from generic to specific: schemas (`ai-*-schema`), core (`ai-core`), providers (`ai-<provider>`),
  integrations (`ai-<service>`), constructors (`ai-constructor-*`), agent packages (`<agent>-*`).
  Each layer uses only the layers above it.
- Depends on: `ai-api-schema`. Add a framework dependency only when code first uses it.
- Every tool declares what it touches; the user approves privileged actions.
- Secrets stay on the agent host and never reach the model or apps.

## Rules for this package

- No domain logic: Unity, Firebase, Assetra and the like belong in integration packages, and an agent's prompts, rules and skills stay in the agent.
- The agent is only an MCP client; it serves no MCP itself.
- Privileged work (files, installation, editors) runs on the agent host, never in a browser or app.
- Secrets stay on the agent host and are never sent to the model or to apps.
- The HTTP API listens on this computer only by default and is not released until the open security questions on the site are answered (pairing, remote access, default permission levels, approval log, allowed folders, trust of third-party skills and tools).
- The HTTP API implements `ai-api-schema`; change the schema first, then the code.

## Next steps

- Pairing for apps (how an app gets the token) and remote access, after the security questions are answered.
- Context limits: trim or summarize long sessions before they exceed the model's window.
- Security review before the first public release.

## Writing and commits

- Never use the em dash in any text: code, comments, docs or commit messages.
- Commit messages carry no Co-Authored-By or other AI attribution.
- When the API or status changes, update the catalog of the site repository
  (https://github.com/IT-Kamianets/ai.itkamianets.com, `src/data/catalog/packages.json` and `src/i18n/ua.json`) and the package docs
  in webart-work.
