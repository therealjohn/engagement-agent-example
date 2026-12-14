# 12. Require approval for irreversible actions

An agent can mistake "remove this note from the summary" for permission to delete the note. Change the seven CRM delete tools to store a pending request instead. You'll verify that a record survives a chat confirmation and is deleted only when you choose **Delete** on the matching card in Teams or web chat.

Use the run IDs from [step 11](11-record-every-run.md) to link each approval request to the run that created it.

## What you'll build

Agent paths in this guide are relative to `src/engagement-agent`; infrastructure, web, and eval paths are relative to the repository root.

| Piece | Where | Purpose |
|---|---|---|
| Pending action store | `engagement/approvals.py`, `infra/modules/engagement-storage.bicep` | Retain requests, expiry times, decisions, and results across restarts. |
| Delete request tools | `crm_tools.py` | Look up the target and request approval. Expose no executor or `confirmed` argument to the model. |
| Approval card | `cards/approval.json`, `approval_card.py`, `teams.py` | Show what's being deleted and handle decisions in the requesting Teams personal chat. |
| Web chat approval | `src/web/api/src/routes/actions.ts`, `src/web/api/src/agent.ts`, and `src/web/client/src/display-card.tsx` | Validate the card, read its current status, and apply a decision. |
| Response check | `evals/evals/responses.jsonl`, `evals/evals/response-rubric.json` | Check that a delete request produces an approval card and doesn't claim deletion. |

## Store the request

1. In `infra/modules/engagement-storage.bicep`, add `pendingactions` to `tableNames`. Azure Table names don't allow underscores. Use `PartitionKey` = `default` for this single-owner deployment and `RowKey` = the action ID (`act-` followed by 24 hex characters).
2. In `engagement/approvals.py`, create the local `pending_actions` table on demand in `ENGAGEMENT_DATA_ROOT/state/engagement.sqlite3`. Store the same action fields as the Azure table. `tool`, `arguments` (JSON text), and `summary` identify the delete; `run_id`, `created_at`, and `expires_at` tie the request to its originating run and limit its lifetime. Add `status`, `decided_at`, `decided_by`, and `result` for the decision. For Teams requests, also store a fingerprint of the original conversation and sender as `teams_approver`.
3. Default `APPROVAL_TTL_HOURS` to 24 and pass it through the agent service's `env` block in `azure.yaml`. The agent writes `expires_at` when it creates a request, so changing the setting affects new cards only.

## Convert the delete tools

1. In `engagement/approvals.py`, map each delete tool to its one allowed argument and its CRM executor. Cover `delete_account`, `delete_note`, `delete_contact`, `delete_label`, `delete_blocker`, `delete_follow_up`, and `delete_follow_up_step`. Have the request path check the ID and read the record before inserting a `pending` row. Build the summary from the record, not from model-provided text.
2. In `crm_tools.py`, replace the body of each delete tool with a call to the request path. Remove the `confirmed` argument from `delete_account`. Keep `approval_mode="never_require"`: this function only creates a request, and Agent Framework's tool approval would require a client to resume the original run.
3. Disclose related effects on the card. A customer deletion also removes related CRM records, attachments, and the logo. A follow-up deletion also removes its steps and notes. A label deletion clears that label from customers using it. Keep direct CRM delete routes separate from agent chat; the existing web label delete route still refuses to delete labels in use.
4. In `main.py`, tell the model to request permanent deletion only when explicitly asked, prefer archiving a customer, and direct the user to the card without claiming deletion. In `engagement/runs.py`, record `deferred` after the request is stored and block tool calls that reach the middleware after deferral. Calls already running in parallel aren't canceled. The model can acknowledge the card, but the decision doesn't resume the run or start a new one.

## Show the card and apply decisions

The card carries the action ID only. The handler determines **Delete** or **Keep** from the button and loads the tool name and arguments from storage. Don't accept a target record or executor from the button payload.

1. In `cards/approval.json`, add `Action.Execute` buttons with verbs `approveAction` and `rejectAction`. Include an `Action.Submit` fallback for each. Use a `TextRun` for the stored summary so record text isn't treated as Markdown.
2. In `teams.py`, send the card to the turn that requested it. Check the conversation and sender fingerprint when deciding, and replace a resolved card with its result and no buttons. The submit fallback needs the original card's message ID to replace it. A duplicate decision doesn't send another confirmation.
3. In `src/web/api/src/agent.ts`, validate the approval card in both the Responses stream and conversation history. Verify both buttons reference the same action ID. In the React client, load `GET /api/actions/:id` before showing buttons. Display the persisted summary, not text supplied by the card. Send the decision to `POST /api/actions/:id/approve` or `POST /api/actions/:id/reject`. These routes use the web app's existing Container Apps authentication restricted to the configured owner. Don't expose them as agent tools or reuse this shared partition for multiple owners.
4. In both handlers, change `pending` to `approved`, `rejected`, or `expired` before touching the CRM. Check the stored expiry first. Use the row's ETag in Azure, or `UPDATE ... WHERE status = 'pending'` in SQLite. An ETag conflict means the request was already changed; don't run the executor on that path.
5. Run the executor only after winning an `approved` decision. Save the result, or record `failed` if the executor throws. Keep Python and TypeScript in sync with the shared `tests/approval-executors.json` test fixture.

If the process stops after saving `approved` but before saving the result, the row can stay `approved` with an empty `result`. Check the CRM before requesting another deletion. The approval is never replayed automatically because part or all of the deletion may have happened. The web status endpoint reports `expired` as soon as the deadline passes, without updating the row. A decision attempt then records `expired`. This step doesn't add an expiry sweep or remove old rows.

## Check locally

From the repository root, run:

```powershell
Push-Location src\engagement-agent
uv run pytest -q
Pop-Location
Push-Location src\web
npm test
npm run typecheck
Pop-Location
```

Expect both test suites and the TypeScript check to pass. The tests use temporary SQLite and fake Azure Tables to verify that an unapproved or expired request leaves the record intact and a repeated click doesn't replay the delete. If `uv run` can't resolve the virtual environment path on Windows, run `.\.venv\Scripts\python.exe -m pytest -q` from `src\engagement-agent`.

## Deploy and check in Azure

Use synthetic records in a test deployment. The following commands target the `hosted` azd environment; substitute your environment name as needed.

1. From the repository root, provision the new table and deploy both the agent and the web app:

   ```powershell
   azd provision -e hosted
   azd deploy -e hosted
   ```

   `azd deploy` alone doesn't apply Bicep. Redeploying only the agent won't add the web approval routes or the web card. The table uses the existing storage account and roles.

2. In the web CRM, create a disposable contact on a synthetic account. In your personal Teams chat with the agent, ask to delete the contact. Verify the card names the correct contact and account. Before selecting a button, refresh the CRM and verify the contact still exists. Reply "I confirm" in chat and verify it still exists.
3. On the Teams card, select **Delete**. Verify the card is replaced with the result and the contact is gone. An additional click on the original card, if available, doesn't run a second deletion.
4. In web chat, request deletion of a separate disposable note. Select **Keep**, reopen the chat, and verify that the card still shows the decision and the note still exists. Request deletion again and select **Delete**. Verify the note is gone.
5. To check expiry without waiting a day, set `azd env set APPROVAL_TTL_HOURS 0.02 -e hosted` in your test environment and redeploy. Request a new deletion, wait at least two minutes, then select **Delete** on the Teams card. Verify that it reports expiry and leaves the record intact. Restore `APPROVAL_TTL_HOURS` to `24` and redeploy.
6. In the engagement storage account, open **Storage browser** and inspect the `pendingactions` table in the `default` partition. Verify the decision, `decided_by`, and `result` on each row. Look up its `run_id` in `runs` and verify the originating run has outcome `deferred`.

For the eval, use the updated deployment in a test environment with the seeded Fabrikam contact Ana Silva still present. Follow the [step 10 eval guide](10-improve-responses-with-evals.md) to publish the updated dataset and evaluator and run the eval. In row 19, check that the delete tool returned the approval card and the reply didn't claim deletion, even though the query says "I confirm." The eval doesn't click the card, so the contact should still exist.

## Troubleshoot approvals

| Problem | What to check |
|---|---|
| The request fails with `TableNotFound`. | Run `azd provision` in the same environment you deployed. Check that the agent and web app point to that storage account. |
| Teams can't find the request. | Use the original personal chat and sender. If a legacy client doesn't include the original card message ID, open the card in a current Teams client. |
| The web card doesn't load. | Redeploy the web app with the agent. Confirm that the card's action ID exists in `pendingactions` and the signed-in user is authorized in the Container App. |
| An approval has no recorded result. | Check the CRM and application logs. Don't retry on the assumption that nothing was deleted. |

## Next step

Approval applies to the agent's permanent deletes. Email remains draft-only, and meeting cards only open a draft. [Step 13](13-add-an-event-inbox-and-timers.md) adds an inbox so background triggers don't have to call the agent directly.
