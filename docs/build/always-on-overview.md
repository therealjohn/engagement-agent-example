# Make the agent always on: steps 11 to 17

An agent can run on a schedule without staying active between runs. The challenge is keeping work, decisions, and messages recoverable when a run overlaps with chat or stops partway through. These chapters add durable records around the agent you built in steps 1 to 10.

## What the steps add

Start with the [run ledger](11-record-every-run.md) so you can trace a retry or an approval back to the run that produced it. Add [approval cards](12-require-approval-for-irreversible-actions.md), then move scheduled work and approval events into an [inbox](13-add-an-event-inbox-and-timers.md). Teams and web chat still call the hosted agent directly and share the worker's lease.

Once background work has a queue, [checkpoint the work scan](14-make-the-work-scan-durable.md) and give Work IQ reads to [narrowly scoped helpers](15-add-helper-agents.md). Store proactive Teams messages in an [outbox](16-deliver-through-an-outbox.md) and [track usage](17-manage-context-and-cost.md) to see how much context the agent uses.

```mermaid
flowchart LR
    H[Web API and approval handlers] --> IN[(Inbox)]
    H -->|optional wake| Q[Storage Queue]
    TI[(Timers)] --> SCH[Minute timer]
    SCH --> IN
    SCH --> WK[Functions worker]
    Q --> WK
    IN --> WK
    WK -->|Responses, background| A[Hosted agent]
    WK -->|claim| L[(Owner lease)]
    C[Teams and web chat] --> A
    C -->|claim| L
    A --> R[(Run ledger)]
    A --> OUT[(Outbox)]
    OUT -->|agent's Teams adapter| TM[Teams]
```

Azure Tables hold events, timers, and run records so you can inspect them even when the agent isn't running. The queue only wakes the worker; a missed wake doesn't lose the event because the minute timer also checks the inbox. The outbox uses a later agent run to dispatch rows deferred during quiet hours.

## The Microsoft 365 identity constraint

Work IQ uses the [delegated token of a signed-in user](09-add-work-context.md#step-5-sign-in-to-work-iq). The Functions worker's managed identity doesn't inherit that consent. Run Work IQ scans interactively as the consented user and leave unattended Work IQ scans disabled. The background daily review can still use the stored CRM records.

## Next step

[Record every run](11-record-every-run.md). Check that a chat request creates a run row before adding approvals or background triggers.
