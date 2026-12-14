# Technology choices

Use these comparisons when adapting the sample. Each page explains the problem a component solves, what the implementation relies on, and where an alternative might fit.

| Choice | What it helps you decide |
|---|---|
| [Agent runtime](0001-agent-runtime.md) | When to run your own code in Foundry rather than configure a prompt agent. |
| [Engagement state store](0002-engagement-state-store.md) | Where to keep records accessible across runs and interfaces. |
| [Model access](0003-model-access.md) | How local and hosted runs authenticate to the model. |
| [Documentation site](0004-documentation-site.md) | How to preview and publish the docs if you fork the sample. |
| [Review in Teams](0005-review-surface.md) | When you need a bot that accepts replies rather than a one-way notification. |
| [Agent memory](0006-agent-memory.md) | What belongs in memory and what stays in the ledger. |
| [Web app architecture](0007-web-app.md) | How to share records without exposing Azure credentials to the browser. |
| [Microsoft 365 work context](0008-work-context.md) | What delegated Work IQ access allows and where it stops. |
| [Run ledger and idempotent effects](0009-run-ledger.md) | How to trace a run and reduce duplicate actions on retry. |
| [Approvals for irreversible actions](0010-approvals.md) | How to enforce a card decision outside the model. |
| [Event inbox and worker](0011-event-inbox-and-worker.md) | When to queue scheduled work rather than invoke the agent directly. |
| [Durable work scan](0012-durable-work-scan.md) | How a scan can resume after an interruption. |
| [Helper agents](0013-helper-agents.md) | When a narrow read-only tool list is enough and when you need stronger isolation. |
| [Outbox for proactive Teams messages](0014-outbox.md) | How to retry delivery and defer messages during quiet hours. |
