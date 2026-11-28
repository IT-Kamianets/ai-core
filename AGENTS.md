# Agent Guide: ai-core

`ai-core` is the **Core** package of the IT Kamianets AI Framework (AI ITKP):
The agent engine: model providers, tools, prompts, rules, skills, sessions, permissions and an HTTP API with streaming.

The framework documentation is the source of truth for what this package does:

- Package page: https://ai.itkamianets.com/packages/ai-core
- All packages, as Markdown for agents: https://ai.itkamianets.com/packages.md
- Architecture: https://ai.itkamianets.com/docs/architecture
- Security: https://ai.itkamianets.com/docs/security

Status: initialized. `src/index.ts` only exports `packageName`; the planned API is in `README.md`.

## Stack and commands

- Node.js 24 LTS, TypeScript 7, ESM only, as few runtime dependencies as possible.
- `npm test` builds `src/` to `dist/` and runs `node --test` on `test/**/*.test.js`. Tests import from `dist/`.
- CI (`.github/workflows/ci.yml`) runs `npm test` on every push to `master` and on pull requests.
- Release: set `version` in `package.json`, push an annotated tag `vX.Y.Z`, create a GitHub release with
  notes. `.github/workflows/publish.yml` publishes to npm with provenance when the `NPM_TOKEN` secret exists.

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

- Agent loop and the provider interface (`defineProvider`), tested with a fake provider.
- Tool definitions (`defineTool`) and permission checks.
- Terminal chat with streaming (`agent.chat()`, `agent.run()`).
- Sessions on disk, system detection, MCP client, then the HTTP API.
- Security review before the first public release.

## Writing and commits

- Never use the em dash in any text: code, comments, docs or commit messages.
- Commit messages carry no Co-Authored-By or other AI attribution.
- When the API or status changes, update the catalog of the site repository
  (https://github.com/IT-Kamianets/ai.itkamianets.com, `src/data/catalog/packages.json` and `src/i18n/ua.json`) and the package docs
  in webart-work.
