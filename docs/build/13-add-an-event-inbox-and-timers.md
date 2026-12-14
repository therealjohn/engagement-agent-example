# 13. Add an event inbox and timers

A run ledger can explain work that started, but it can't hold a check that's due tomorrow. Put background work in an Azure Table inbox and use an Azure Functions worker to turn due timers into events and start each batch when the agent is free. You'll be able to schedule a customer check, pause background work without turning off chat, and trace the completed event to its run.

Use the run ledger from [step 11](11-record-every-run.md) and the approval decisions from [step 12](12-require-approval-for-irreversible-actions.md).

## What you'll build

| Component | Location | Responsibility |
|---|---|---|
| Event producers | `src/web/api/src/routes/inbox.ts`, `src/web/api/src/inbox.ts`, `src/engagement-agent/engagement/inbox.py` | Save external events and approval decisions. Don't call the agent. |
| Timer tools | `src/engagement-agent/timer_tools.py` | Schedule, list, and cancel a check. Pause or resume background work. |
| Functions worker | `src/web/worker/src/functions.ts` and `worker.ts` | Poll timers, recover interrupted work, and dispatch inbox events through Responses. |
| Execution lease | `src/web/worker/src/worker.ts`, `src/engagement-agent/engagement/inbox.py`, `main.py`, and `teams.py` | Admit one run at a time for the deployment. |
| Owner controls | **Overview** > **Agent background work** | Inspect events and timers, pause or resume, and enable the new daily review. |

```mermaid
flowchart LR
    H[Web API and approval handlers] -->|save event| I[(Inbox table)]
    H -->|optional wake| Q[Azure Storage Queue]
    P[Minute timer] --> T[(Timers table)]
    P --> I
    I --> W[Functions worker]
    Q --> W
    W -->|claim| L[(Owner lease)]
    W -->|Responses| A[Hosted agent]
    C[Teams and web chat] -->|claim| L
    C --> A
    A --> R[(Run ledger)]
```

Keep the inbox in Tables so you can inspect a pending event and trace its outcome by ID. The `wake` Azure Storage Queue holds only the owner key, `default`, encoded as Base64 for the Functions queue trigger. Missing or duplicate wake messages don't change which events the worker processes. The minute timer is the fallback. No Service Bus or Foundry Invocations endpoint is needed.

## Record events and timers

1. In `infra/modules/engagement-storage.bicep`, provision `inbox`, `timers`, `lease`, and `agentstate` in the engagement storage account. Store each row in partition `default`. This sample has one owner per deployment.
2. Write inbox rows with `type`, `origin`, `priority`, `payload` (JSON text), `received_at`, `attempts`, and `status`. Use create, not upsert, and treat a 409 conflict as a duplicate. Return `202 Accepted` from `POST /api/events` on an original or duplicate submission. Require the existing owner sign-in and accept only `type: "external"` on that route. Limit serialized payloads to 32 KiB.
3. After saving a final approval decision, write the event from the Teams or web decision handler. Store `inbox_state: "pending"` with the final decision and change it to `sent` after inserting the event. The timer retries pending publications. If a click already deleted a record, publishing or replaying the notification never runs that deletion again.
4. In `timer_tools.py`, store one-time checks in `timers` and use the same local date parsing as meeting requests. `schedule_check` accepts "in 15 minutes", a weekday, or `YYYY-MM-DD` with optional `HH:MM`. A date without a time uses 9 AM in `ENGAGEMENT_TIME_ZONE` (default `America/New_York`). Require a known customer and a date between 10 minutes and 30 days away. Allow at most three open checks per customer.

| Event | Row key |
|---|---|
| Daily review | `schedule:daily-review:<due UTC>`, for example `schedule:daily-review:20261215T130000000Z` |
| One-time check | `timer:<check ID>` |
| Approval decision | `approval:<action ID>` |
| External event | `external:<source>:<sourceId>` |

One-time timer rows store `kind: "follow_up"`, `account_id`, `input` (the reason), `due_at` in UTC, and `enabled`. A background check can schedule one additional check for the same customer. Its ID is derived from the first check, so a retry can't schedule another one. The additional check can't schedule a third.

The worker seeds `daily-review` with `0 8 * * 1-5` in `America/New_York`. It creates this row once, disabled by default, and doesn't overwrite it on redeploy. Before inserting a due timer event, the worker uses the timer's ETag to store `firing_id`. After insertion, it advances the recurring timer or disables the one-time check. Another tick can finish an interrupted write using the same event ID. A timer can't be canceled after it starts moving to the inbox.

## Run and recover background work

1. Register the `tick` timer and `wake` Storage Queue trigger in the Node 22 Functions app. The minute tick moves due timers, expires approvals, and reconciles missing approval events, even when background runs are paused. An overdue recurring schedule fires once, then advances to its next future occurrence.
2. Check `agentstate/settings.paused_until`, then claim `lease/owner` with an ETag or insert it if missing. The worker takes the highest-priority ready event, then the oldest. It batches up to ten consecutive approval decisions; each daily review, customer check, and external event runs separately.
3. Assign the lease's run ID to the claimed inbox rows and submit a new Responses request with `background: true` and `store: true`. Send the task as text. Put the opaque lease ID in `metadata.engagement_batch`, which the Responses host verifies and binds to one response before calling the model. The same ID appears in `runs` with `trigger: "inbox"`. No prior conversation is needed.
4. Poll the response to completion. The worker marks the events `done` when the response completes and the run ledger records success. A capped run fails. Other failures back off and retry up to three total attempts. If the worker loses the result of a submission, it waits for the lease to expire before recovering the rows. A successful run in the ledger is enough to complete its events without replaying it.

The lease lasts `RUN_MAX_SECONDS` plus 60 seconds. The host bounds execution rather than renewing a lease for an unresponsive request. Teams and Responses chat bypass the inbox but take the same lease at the host. A chat turn can wait up to 60 seconds for the current batch and reserve the next turn. If a batch hangs or the caller disconnects, the lease timeout provides recovery.

Background tools are limited in `engagement/runs.py`. The daily review can read CRM, save the plan, and send its status card. A customer check can read CRM, send one Teams update under a key derived from its timer event, and schedule at most one more check for the same customer. External events have read-only CRM tools; approval events can't use tools. Background runs can't call Work IQ. The `work-scan` routine stays disabled until [step 14](14-make-the-work-scan-durable.md) addresses the scan and its delegated identity.

After 30 days, the worker removes payloads and errors from handled inbox rows. It keeps the row keys for duplicate detection. It doesn't delete the run ledger, effects, or approval history.

## Check locally

From the repository root, run:

```powershell
Push-Location src\engagement-agent
uv run pytest -q
Pop-Location
Push-Location src\web
npm ci
npm test
npm run build
Pop-Location
Push-Location src\web\worker
npm ci
npm test
Pop-Location
```

Expect all three test suites and the web build to pass. The tests use fake storage and models. The Python suite also submits and polls a background request through the installed Responses host, and the worker tests verify that overlapping wake-ups don't start a second run for the same owner. If `uv run` can't launch on Windows, run `.\.venv\Scripts\python.exe -m pytest -q` from `src\engagement-agent`.

## Deploy and test in Azure

Use the existing `hosted` azd environment and synthetic CRM records. `infra/modules/worker.bicep` creates a Linux Flex Consumption app with Node 22. Its managed identity has **Storage Table Data Contributor** and **Storage Queue Data Contributor** on the engagement storage account, and **Azure AI User** on the Foundry project. A separate account holds the Functions host state and deployment package. `azure.yaml` registers `src/web/worker` as the `worker` service; deploy it with the agent and web app so all three have the matching schema and lease protocol.

1. In `azure.yaml`, remove the entire `services.daily-review` block added in [step 8](08-add-teams.md#step-3-add-the-scheduled-routine). The current sample already omits it. Keep the `worker` service, which schedules the daily review through the inbox.
2. From the repository root, disable the existing Foundry routine in `hosted`, if present. Removing it from `azure.yaml` doesn't stop a routine that's already deployed. Let any daily review already in progress finish.

   ```powershell
   azd ai routine disable daily-review -e hosted
   ```

3. Provision and deploy all services. `azd deploy` alone can't create the tables or Function app. The new timer starts disabled.

   ```powershell
   azd provision -e hosted
   azd deploy -e hosted
   ```

4. In the Azure portal, open the worker Function app and check that `tick` and `wake` are listed. After a minute, open the web app. Under **Overview** > **Agent background work**, select **Refresh** until the disabled **Daily review** appears.
5. Select **Pause for 1 hour**. From the console on the signed-in web app tab, submit the same sample event twice:

   ```javascript
   const event = {
     type: "external",
     source: "smoke-test",
     sourceId: crypto.randomUUID(),
     payload: { summary: "Synthetic inbox test" }
   };
   for (let attempt = 0; attempt < 2; attempt++) {
     const response = await fetch("/api/events", {
       method: "POST",
       headers: { "Content-Type": "application/json" },
       body: JSON.stringify(event)
     });
     console.log(response.status, await response.json());
   }
   ```

   Expect `202` twice, with `duplicate: false` then `duplicate: true`. The inbox shows one pending event. Send a Teams message or web chat turn to verify chat still works. Select **Resume** and refresh after the next tick.
6. In the engagement storage account's **Storage browser**, inspect `inbox`. Verify the event is `done` with `attempts: 1` and a `response_id`. Look up its `run_id` in `runs`; expect `trigger: "inbox"` and `status: "succeeded"`.
7. In Teams, ask the agent to check a disposable customer in 15 minutes and give a reason. Verify the time in **Upcoming timers**. After the deadline, refresh and check for `timer:<check ID>` in `inbox`. Expect a completed run and, if the check found relevant information, one Teams update. Try **Cancel** on a separate check before it comes due and verify that it creates no event.
8. On a disposable delete approval card, select **Keep**. Verify that `approval:<action ID>` is recorded once and the record remains intact. For a missed wake, the next minute tick still picks it up.
9. With the old routine disabled or absent, select **Enable daily review**. Verify the next scheduled time and confirm that the next review produces one scheduled inbox row, a saved plan, and the usual Teams card. Enabling an overdue timer runs one catch-up review.
10. After verifying the new daily review, delete the disabled Foundry routine if it still exists:

    ```powershell
    azd ai routine delete daily-review -e hosted
    ```

To check interruption recovery, use a test environment and stop the worker after a synthetic event reaches `claimed`. Restart the worker after the lease expires. If the previous response recorded success, the worker completes the event from the ledger. Otherwise, it retries after backoff without repeating a recorded Teams delivery.

## Troubleshoot and roll back

| Symptom | What to check |
|---|---|
| The overview doesn't show a timer | Verify the Function deployment, `tick` logs, and the worker's Table Storage role. Check that the selected Azure region supports Flex Consumption. |
| Events stay pending | Check `paused_until` and `lease/owner`. A failed wake can delay work until the next tick. An interrupted submission can stay claimed until its lease expires. |
| A run gets 401 or 403 from Foundry | Verify the worker identity has **Azure AI User** on the Foundry project and that `FOUNDRY_PROJECT_ENDPOINT` and `AGENT_NAME` target the deployed agent. Allow time for role assignments to propagate. |
| Rows retry with no `runs` entry | Deploy the worker and agent together. Check the agent's Table access and whether its Responses endpoint preserved the `engagement_batch` metadata. |
| The daily card arrives twice | Check that the Foundry `daily-review` routine is disabled or deleted. Compare the inbox row and the `effects` ledger before submitting another event. |

Flex Consumption bills per execution and memory time. The minute timer runs about 43,800 times per month; calls to the model occur only for dispatched work.

To roll back, disable the daily timer and pause background work. Let any active worker run finish, then stop the Function app. If the old routine still exists, re-enable it with `azd ai routine enable daily-review -e hosted`. If you deleted it, restore the [step 8 service block](08-add-teams.md#step-3-add-the-scheduled-routine) and deploy only that routine with `azd deploy daily-review -e hosted`. Keep the engagement storage account and run history; `azd down` would remove resources beyond this step.

## Next step

The inbox retains work that hasn't started. It doesn't checkpoint progress inside a long run. [Step 14](14-make-the-work-scan-durable.md) adds checkpoints for the work scan.
