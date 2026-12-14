# Architecture

Foundry Agent Service hosts the Python agent. Azure Functions starts scheduled work, and Azure Storage holds the data that must outlast a conversation. The web app and Teams use the same engagement ledger, so a change made through one surface is visible from the other.

## Components

```mermaid
flowchart LR
    T[(Timers)] --> F[Azure Functions worker]
    API -->|external events and decisions| I[(Inbox)]
    F -->|due timer events| I
    I -->|pending events| F
    F -->|background Responses call| A[Foundry hosted agent<br>Agent Framework, Python]
    Y[You in Teams] <-->|Activity protocol| A
    W[You in web app] <--> API[React + Fastify<br>Container App]
    API <--> S[(Engagement ledger and plans<br>Azure Tables and Blobs)]
    API <-->|streaming chat| A
    A <--> S
    A --> M[Foundry model deployment]
    A -->|interactive, via read-only helpers| WIQ[Work IQ toolbox]
    A -->|approval decisions| I
    A --> OUT[(Proactive Teams outbox)]
    OUT -->|agent's Teams adapter| Y
    A <--> MEM[(Optional memory store)]
```

Chat goes directly to the hosted agent; background work enters through the inbox. Both paths use the same owner lease to avoid overlapping runs. The deployment has one owner. It doesn't partition records for multiple users.

## Review lifecycle

1. A chat message, local command, or due timer starts the review. In the hosted background path, the worker loads an event from the inbox and calls the agent through the Responses endpoint.
2. The agent reads accounts, signals, and commitments. Code selects accounts with no next engagement, overdue work, or signals at or above their thresholds.
3. The model proposes actions using that evidence. Code checks coverage and evidence references before saving the review.
4. The agent writes the plan to `ENGAGEMENT_DATA_ROOT/output/plan-<date>.md` locally or the `plans` blob container when hosted. A scheduled review prepares a proactive Teams card.

The [run ledger](../build/11-record-every-run.md) records the trigger, outcome, and tool count. Stable effect keys reduce duplicate actions when a run is retried. The [outbox](../build/16-deliver-through-an-outbox.md) stores proactive messages before sending them. A message deferred during quiet hours is delivered by a later agent run, not by a separate timer.

## Delete approval lifecycle

A model-facing delete tool stores a pending request and marks the run `deferred`. The approval card in Teams or web chat identifies the record. When you select **Delete** or **Keep**, the handler uses an ETag to apply the decision to the pending row. Only the winning approval executes the stored operation; it doesn't need another model call.

The handler [publishes the recorded outcome](../build/13-add-an-event-inbox-and-timers.md) to the inbox. The worker can summarize the result but can't replay the delete.

## Where each concern is handled

| Concern | Where to change it |
|---|---|
| Model, tools, and validation | `src/engagement-agent/main.py` and `engagement/review.py`. Select the [Foundry model deployment](configuration.md#foundry-settings) through configuration. |
| Shared records and local state | `engagement/azure_storage.py` for Azure Tables and Blobs; `engagement/store.py` and `engagement/state.py` for JSON and SQLite. |
| Scheduled and background work | `src/web/worker/src/worker.ts` and `functions.ts`. The minute tick and optional Storage Queue wake drain the same inbox. |
| Preferences and standing instructions | `engagement/memory.py` and its `MemoryBackend` adapters. Memory doesn't replace the engagement ledger. |
| Work IQ and scan recovery | `work_context.py` and `helpers.py`. Scans save checkpoints and use deterministic record IDs. A worker's managed identity doesn't inherit the user's consent; keep unattended Work IQ scans disabled. |
