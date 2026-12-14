# Event inbox and worker

Queue background work before starting the model. A durable inbox lets you pause new runs, recover after a missed wake, and see which run handled each event. Azure Functions checks timers without relying on the web app to stay running.

## Decision

- Keep the inbox, timers, owner lease, and pause settings in Azure Tables. The single-owner deployment uses partition `default`. Create events with source-derived keys, so a duplicate insert can't replace an existing event.
- Run a Node 22 Azure Functions app on Flex Consumption. Its minute trigger moves due timers to the inbox, sweeps and reconciles approval events, and drains pending work. A separate Azure Storage Queue trigger wakes the same worker sooner. The queue contains only an owner key. No Service Bus is needed.
- Call the existing Responses endpoint with a scoped task in plain text and an opaque lease ID in request metadata. The host checks and binds the lease before running the model. The same run ID links the inbox and run ledger. The worker recovers from interrupted requests without relying on Foundry to reenter the run.
- Keep chat interactive. Teams and Responses turns acquire the same execution lease inside the agent host. The [outbox](0014-outbox.md) handles proactive sends only.

### Lease and recovery

The lease row is `lease/default/owner`. The holder uses an ETag to change `holder`, `kind`, and `expires_at`. The worker also writes the batch scope and source; the host binds a single `response_id`. An interactive turn waits at most 60 seconds and reserves the next turn with `yield_until` while a background run is active. The worker drains only one batch per invocation.

The lease lasts `RUN_MAX_SECONDS` plus a 60-second margin. The host bounds the model run inside that window. Failed or ambiguous submissions can leave the lease intact until expiry instead of allowing an immediate overlapping retry. On recovery, a successful run ledger row completes its events without replay. Otherwise the worker retries up to three total attempts with backoff. The lease serializes normal runs; individual CRM writes and external delivery still need their own idempotency protection.

## Options considered

| Option | Decision |
|---|---|
| Tables, a Functions timer, and a Storage Queue wake | Chosen. Tables are queryable and retain work. The queue reduces latency without becoming a second inbox. |
| Service Bus sessions | Rejected. The application still needs an editable inbox and a way to serialize interactive turns. |
| Foundry routines or reminders | Rejected for these schedules. They call the agent directly instead of inserting an inbox event. |
| Foundry Invocations as the worker | Rejected. Handlers and the scheduler stay outside the model runtime. |
| Timer loop in the web app | Rejected. The web app scales to zero. |
| Durable Functions or hosted workflow recovery | Consider them if you need to orchestrate multiple durable activities. Here the worker retries the request; an individual procedure such as the work scan keeps its own checkpoints. |

## Consequences

- Remove the legacy daily review routine from `azure.yaml`. Disable any deployed copy before enabling the new timer, then delete the old routine after verifying the cutover.
- A pause defers new runs without canceling the current run. Due timers and decisions still make it to the inbox.
- The worker uses its own managed identity and doesn't have the owner's Work IQ consent. Use the [interactive work scan](../build/14-make-the-work-scan-durable.md) instead of enabling unattended Work IQ scans.
- Customer checks and the daily card use stable effect keys across retries. Failed deliveries and uncertain storage writes still need inspection. Retention strips old inbox payloads without removing deduplication keys.
