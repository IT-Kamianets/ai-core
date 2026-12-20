# @wawjs/ai-core

## 0.5.0

### Minor Changes

- [#3](https://github.com/IT-Kamianets/ai-core/pull/3) [`092b444`](https://github.com/IT-Kamianets/ai-core/commit/092b444daad4a4b3c5290991a58922660ba5cb38) Thanks [@CrackerakiUA](https://github.com/CrackerakiUA)! - Tools get the approver of the turn as `context.approve`, so a tool that runs work of its own (a delegated plan, a sub-agent) can still ask the user before privileged steps. Each such request is also streamed as an `approval_request` event, so apps on the HTTP API see and answer it like any other. It is absent when nobody can approve.

### Patch Changes

- [#3](https://github.com/IT-Kamianets/ai-core/pull/3) [`df384c4`](https://github.com/IT-Kamianets/ai-core/commit/df384c419fa8115aa16529a9a7ed06704f09a342) Thanks [@CrackerakiUA](https://github.com/CrackerakiUA)! - Dependencies are pinned to exact versions (`@wawjs/ai-api-schema` 0.2.1, `@modelcontextprotocol/client` 2.4.0), so every install of a given ai-core version gets the same tree.

## 0.4.3

### Patch Changes

- [#1](https://github.com/IT-Kamianets/ai-core/pull/1) [`78dda37`](https://github.com/IT-Kamianets/ai-core/commit/78dda37a7c9527bdb9d0f5642c08d08142059bd8) Thanks [@CrackerakiUA](https://github.com/CrackerakiUA)! - The package now ships `AI.md` (a usage guide for coding agents) and `BREAKING.md` (what to change on a major
  update). Releases are published from pull requests with a changelog; the API is unchanged.
