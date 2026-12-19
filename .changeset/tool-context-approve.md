---
"@wawjs/ai-core": minor
---

Tools get the approver of the turn as `context.approve`, so a tool that runs work of its own (a delegated plan, a sub-agent) can still ask the user before privileged steps. Each such request is also streamed as an `approval_request` event, so apps on the HTTP API see and answer it like any other. It is absent when nobody can approve.
