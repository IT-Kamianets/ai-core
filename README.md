# ai-core

The agent engine: model providers, tools, prompts, rules, skills, sessions, permissions and an HTTP API with streaming.

Part of the [IT Kamianets AI Framework](https://ai.itkamianets.com) (AI ITKP), layer **Core**.
Package page: https://ai.itkamianets.com/packages/ai-core

> Status: **initialized**. The repository, build, tests and CI are set up; the API below is planned
> and not written yet. Names and APIs may still change. Not published to npm yet.

Every agent built on the framework runs on `ai-core`. It owns the agent loop: it sends the conversation to a model provider, runs the tools the model asks for after checking permissions, and streams every step to the terminal or to an app over HTTP. It knows nothing about Unity, Firebase or any other domain: those come as tool packages, and an agent's own prompts, rules and skills come from the agent.

## Planned API

| API | What it does |
|---|---|
| `createAgent(options)` | Creates an agent from a name, a provider, tools, rules and skills. |
| `agent.chat()` | Starts an interactive session in the terminal. |
| `agent.run(prompt)` | Runs one task and returns the result, for scripts and one-shot commands. |
| `agent.serve(options)` | Starts the HTTP API with streaming, on this computer only by default. |
| `defineTool(definition)` | Declares a tool: name, description, JSON Schema input, permissions and the function that runs it. |
| `defineProvider(definition)` | Declares a model provider; `ai-<provider>` packages are built with it. |
| `mcpTools(server)` | Connects to an MCP server and returns its tools as `ai-core` tools. |
| `detectSystem()` | Returns the OS, CPU, GPU, RAM and free disk of the agent host. |

## Depends on / used by

- Depends on: `ai-api-schema`
- Used by: `ai-ollama`, `ai-unity`, `ai-assetra`, `ai-firebase`, `ai-constructor-cli`

## Development

Node.js 24 LTS, TypeScript, ESM only.

```bash
npm install
npm test      # builds to dist/ and runs node --test
```

To work on it next to an agent, clone it, `npm link` it and link it in the agent
(see [Build an agent](https://ai.itkamianets.com/docs/build-an-agent)).

## License

MIT
