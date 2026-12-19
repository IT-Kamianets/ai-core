---
"@wawjs/ai-core": minor
---

Tools get the approver of the turn as `context.approve`, so a tool that runs work of its own (a delegated plan, a sub-agent) can still ask the user before privileged steps. It is absent when nobody can approve.
