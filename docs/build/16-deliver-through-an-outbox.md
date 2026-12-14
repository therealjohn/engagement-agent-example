# 16. Deliver through an outbox

A scheduled Teams update shouldn't disappear if delivery fails, or interrupt you during quiet hours. Store proactive text and cards in an outbox before the agent's Teams adapter sends them. You'll inspect a pending message and see a later run deliver it when it's due. Use the [run ID](11-record-every-run.md) to deduplicate enqueue attempts and the [background trigger](13-add-an-event-inbox-and-timers.md) to identify messages subject to quiet hours.

## Add the outbox and dispatcher

1. In `infra/modules/engagement-storage.bicep`, add the `outbox` table. Use `outbox.json` in the local data folder as its development counterpart. Store the activity, delivery time, status, and attempt count.
2. In `teams.py`, make `send` and `send_card` insert an outbox row using a key derived from the run ID and activity content. Reuse an existing row for the same key. Set `deliver_after` to the end of quiet hours for `schedule` and `follow_up` batches that arrive within the quiet window.
3. Before sending a due activity, claim its row with an ETag. Mark successful deliveries `sent` and retry failures up to five attempts. Allow another run to reclaim a `sending` row older than five minutes.
4. Dispatch due rows after enqueue and at the start of a run. A deferred row waits for a later agent run; ending quiet hours doesn't wake the agent by itself.

Keep `reply_once` and card-action responses synchronous because they answer an incoming Teams activity. The outbox deduplicates entries, but it can't guarantee exactly-once delivery if the process stops after Teams accepts the message and before the dispatcher records success.

## Configure quiet hours

The defaults are `20:00-07:30` in `UTC`. For a hosted test, add these entries to the agent service's existing `env` map in `azure.yaml`:

```yaml
QUIET_HOURS: ${QUIET_HOURS}
QUIET_HOURS_TIME_ZONE: ${QUIET_HOURS_TIME_ZONE}
```

From the repository root, set a test window and deploy it. Replace the example times with a short interval that includes the current time in your chosen IANA time zone:

```powershell
azd env set QUIET_HOURS "20:00-20:15" -e hosted
azd env set QUIET_HOURS_TIME_ZONE "America/Los_Angeles" -e hosted
azd provision -e hosted
azd deploy agent-framework-agent-basic-responses -e hosted
```

Invalid time zones or intervals make the send fail rather than falling back.

## Check your work

From `src/engagement-agent`, run:

```powershell
uv run pytest tests/test_teams.py tests/test_runs.py
```

Expect the tests to pass. The outbox test enqueues the same message twice under one run ID and finds one row and zero deliveries before the due time. After the row becomes due, the first dispatch sends one message and the second sends none.

In the hosted test deployment, use a connected Teams chat:

1. Let a [daily review timer](13-add-an-event-inbox-and-timers.md#deploy-and-test-in-azure) fire during the window. In the engagement storage account, check for a `pending` row in `outbox` with `deliver_after` at the end of quiet hours. The review card shouldn't arrive yet.
2. After quiet hours, start a new agent run by sending the bot a message. Confirm that the deferred card arrives and its outbox row changes to `sent`. Send a second chat message and confirm the same card doesn't arrive again.
3. Restore your normal quiet-hours settings in azd and redeploy the agent.

## Next step

[Manage context and cost](17-manage-context-and-cost.md) by recording token usage and summarizing older Teams messages.
