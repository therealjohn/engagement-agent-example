# Outbox for proactive Teams messages

Persist proactive Teams messages before delivery so they can be retried or held during quiet hours. Keep the dispatcher in the hosted agent to reuse the existing Teams adapter and bot identity.

## Requirements

| Requirement | Reason |
|---|---|
| Repeated enqueue attempts reuse an existing row | The outbox keys messages by run ID and activity content. Effects that need deduplication across different run IDs use a separate stable intent key. |
| Background messages wait for working hours | Follow-ups and scans can finish at any time. |
| Teams messages don't collide with background runs | In step 13 they wait up to 60 seconds and may be asked to retry. |
| Sending uses the existing bot | The bot azd created is bound to the agent instance identity ([0008](0008-work-context.md)). |

## Decision

- Proactive `send` and `send_card` calls create an `outbox` row before delivery. The key combines the active run ID and a hash of the activity content.
- The in-agent dispatcher sends due rows through the existing Teams adapter. It claims rows with an ETag and retries stale `sending` rows after five minutes.
- Scheduled and follow-up batches defer delivery during configured quiet hours. A later agent run dispatches due rows; the current implementation does not wake the agent at the quiet-hours boundary.
- Direct interactive replies and card-action responses remain synchronous. Teams turns are not routed through the inbox because worker-started Work IQ identity has not been verified.
- The `outbox` table is provisioned in the existing storage account. Local runs use `outbox.json`.

## Options considered

| Option | Decision |
|---|---|
| Durable outbox with in-agent dispatcher | Chosen for proactive sends. Reuses the bot and proactive code already in the agent. |
| Dispatcher in the Function app | Deferred. The bot is bound to the agent identity, and no separate bot sender has been verified. |
| Route Teams turns through the inbox | Deferred until worker-started turns preserve the required Work IQ identity. |

## Consequences

- An activity can be delivered later than the run that queued it if quiet hours defer it. It waits for the next agent run.
- A crash after Teams accepted a message but before the row became `sent` can cause a duplicate after the five-minute recovery window.
- Inspect pending or failed messages in the `outbox` table. The outbox doesn't compare the current report with earlier reports to decide whether anything changed.
- The existing Teams identity and interactive lease remain in place.
