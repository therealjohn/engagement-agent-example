# Run ledger and idempotent effects

Record each run so you can find what triggered it and what happened. Claim a stable key before effects such as sending a review card, so a retry can recognize the original intent.

## Requirements

| Requirement | Reason |
|---|---|
| One record per run, whatever started it | Teams, web chat, and background work share one place to look up outcomes and reported usage. |
| Side effects happen once per intent | Steps 13 and 14 retry failed runs. A retry must not send a second review card or create a second follow-up. |
| Concurrent writes don't overwrite each other | Use an ETag when reading, changing, and writing a shared row so a concurrent write can be detected. |
| Runs have limits | A run that loops on tool calls must stop on its own. |
| Works locally and hosted | Every earlier step runs both ways. |

## Decision

Add three things: two tables in the existing storage account (SQLite locally) and one write helper.

- The `runs` table has one row per run: trigger, source, status, outcome, timing, tool calls, reported usage, and error. Agent Framework middleware passes the run ID to tools and adds it to trace spans. The model doesn't choose the ID.
- An `effects` table keyed by a domain idempotency key, such as `status-card:<date>` or `reply:<activity id>`. The `once(key, action)` helper inserts the key as `started`, runs the action, and marks it `done`. An insert conflict means the effect already happened or is in progress. A `started` row older than its timeout is treated as unknown and can be retried.
- An `update_with_etag` helper for read-modify-write, used for every row that two processes can change.

Function middleware enforces `RUN_MAX_TOOL_CALLS` (40) and `RUN_MAX_SECONDS` (300).

## Options considered

| Option | Decision |
|---|---|
| Tables in the existing storage account | Chosen. No new service, works with the web app, and insert conflicts give deduplication. |
| Rely on hosted-agent traces only | Rejected. Traces show what happened but can't stop an effect from happening twice, and local runs don't have them. |
| Idempotency keys from the run ID | Rejected. A retry is a new run, so the key must come from the intent, not the run. |
| Foundry durable state store | Rejected. Hosted only, and the web app can't read it. |

## Consequences

- Use a key that identifies the intended effect, such as a review date or an incoming activity ID. A new run ID alone won't match an earlier attempt.
- A crash between the effect and marking it `done` can leave the key `started`. After expiry a retry may repeat the effect. The ledger doesn't guarantee exactly-once delivery.
- Web chat and legacy routine runs are recorded as `responses`. [Step 13](../build/13-add-an-event-inbox-and-timers.md) binds worker requests to an inbox lease so the ledger can record them as `inbox`.
- Azure Tables doesn't create tables on write, so `runs` and `effects` are declared in Bicep and need `azd provision`.
