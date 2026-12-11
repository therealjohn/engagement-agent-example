# Architecture

**Status:** The hosted agent, shared state store, memory, web app, and Teams surface are implemented through stage 8. Stage 9 Microsoft 365 work context is written and unit tested but not yet tested end to end.

## Components

```mermaid
flowchart LR
    R[Foundry routines<br>daily review, 4-hour work scan] --> A
    Y[You in Teams] <-->|questions,<br>corrections| A
    W[You in web app] <--> API[React + Fastify<br>Container App]
    API <--> S
    API <-->|streaming chat| A
    subgraph A[Hosted agent: Agent Framework, Python]
        L[Load priorities, signals,<br>and open commitments] --> C[Find candidates<br>deterministic rules]
        C --> J[Judge and explain<br>model call]
        J --> V[Validate output<br>and apply approval rules]
    end
    A <--> S[(Engagement state<br>local: JSON + SQLite<br>hosted: Azure Tables + Blob)]
    A --> M[Foundry model deployment]
    A --> D[Data sources<br>sample files or private inputs]
    A --> O[Local preview<br>plan-date.md, stages 2-4]
    A -->|ask_work_iq| WIQ[Work IQ toolbox, stage 9<br>meetings, chats, email]
    A <--> MEM[(Foundry memory, stage 6<br>MemoryBackend interface<br>optional external adapter)]
```

## Run lifecycle (stage 2 scope)

1. A trigger starts the run: you, locally, or a Foundry routine once hosted.
2. The agent loads priority accounts, recent telemetry signals, and open commitments from the configured data source and the state store.
3. Code, not the model, selects candidate accounts: priority accounts with no next engagement, overdue commitments, and signals above a threshold.
4. The model reviews each candidate and proposes a next step or an explicit reason to wait, citing the evidence it used.
5. Code validates the response: every priority account is covered, every proposal cites known evidence, and every commitment has an owner and date.
6. The agent writes the plan message to `ENGAGEMENT_DATA_ROOT/output/plan-<date>.md` locally, or to the `plans` blob container when hosted, and records the run in the state store. The web app (stage 7) provides a UI and chat over the shared ledger. Teams delivery is added in stage 8.

Nothing is sent, booked, or changed outside the state store in this scope.

## Where each concern is handled

| Concern | Handled by |
|---|---|
| Schedule | Foundry routine (hosted); manual run (local) |
| Durable state | Local files and SQLite, or Azure Table and Blob Storage when hosted ([0002](../decisions/0002-engagement-state-store.md)) |
| Memory of instructions, preferences, and outcomes | Foundry memory through `MemoryBackend` in stage 6 ([0006](../decisions/0006-agent-memory.md)); [optional Empirical adapter](../build/other-memory-services.md) |
| Model access | Foundry project deployment with Entra ID ([0003](../decisions/0003-model-access.md)) |
| Review and corrections | Web app from stage 7 ([0007](../decisions/0007-web-app.md)); Teams chat and proactive messages from stage 8 ([0005](../decisions/0005-review-surface.md)) |
| Approval of side effects | Application code: explicit-only `add_follow_up`; the stage 9 work scan needs evidence, a source key, and a per-scan cap; email is draft-only ([0008](../decisions/0008-work-context.md)) |
| Private data separation | `ENGAGEMENT_DATA_ROOT` outside the repository ([configuration](configuration.md)) |
| Microsoft 365 identity | Delegated Work IQ OAuth connection; the work-scan routine runs as its creator ([0008](../decisions/0008-work-context.md)) |
