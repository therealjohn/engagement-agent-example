# 14. Make the work scan durable

An inbox can retry a failed scan, but without a checkpoint the scan starts over and can recreate a follow-up it already saved. Move the [step 9 scan](09-add-work-context.md) into `run_work_scan`, checkpoint each phase and item, and derive record IDs from their sources. You'll retry an interrupted scan with the same ID and see each follow-up exactly once.

## What the code adds

| Component | Location | Behavior |
|---|---|---|
| `run_work_scan` | `work_context.py` | Reconciles open meeting requests, asks three fixed Work IQ questions, extracts items, and applies validated proposals |
| `scans` table | Azure Tables | Saves the scan window, phase, cursor, counts, blocker, and completion time |
| `processed` table | Azure Tables | Stores one SHA-256-keyed row per processed source with a 90-day expiry value |
| `workscans` container | Azure Blob Storage | Stores Work IQ answers and extracted item lists |
| Local equivalents | `workcontext.json` and `workscans/` | Supports repeatable local runs |
| Deterministic writes | `work_context.py` | Derives follow-up, evidence-note, and draft IDs from the source key |

The scan ID is supplied by the caller and reused on retries. For manual scans, the current unfinished scan ID is saved in `workcontext` and reused automatically. The Functions worker must pass the inbox event ID when it starts a background scan.

## How a scan proceeds

1. Reconcile open meeting requests and save a cursor after each request.
2. Ask Work IQ about meetings and transcripts, Teams chats, and customer email. Save each answer to Blob Storage before advancing.
3. Extract structured items using the current Foundry chat model. [Step 15](15-add-helper-agents.md) replaces this direct extraction call with a narrow helper agent.
4. Validate the account, dates, owner, evidence, and follow-up relationship in code. Create a follow-up only when the evidence is present and the account is known. Cap new follow-ups using `WORK_SCAN_MAX_FOLLOW_UPS`.
5. Mark each item processed and checkpoint its cursor. Advance the saved window only after every item completes.

The source key is computed from the area, normalized title, date, and sorted participant names. It does not depend on a model-generated key or on Work IQ citation IDs. The deterministic follow-up ID and evidence-note ID prevent duplicate records if the process stops between a write and the checkpoint.

The agent no longer receives the old `start_work_scan`, `finish_work_scan`, or per-item write tools. Its tool list includes `run_work_scan` instead. The old Python functions remain for compatibility with the earlier focused tests, but are not exposed to the model.

## Work IQ identity and scheduling

The hosted timer in `azure.yaml` remains disabled. The Functions worker uses its own identity and currently cannot be assumed to have a user's delegated Work IQ consent. Do not enable unattended scans until you verify the Work IQ identity path described in the [Microsoft 365 identity constraint](always-on-overview.md#the-microsoft-365-identity-constraint).

For a manual test, use an interactive Teams or playground conversation where Work IQ consent is available, then ask the agent to run a work scan. If Work IQ returns a consent or availability blocker, the scan records the blocker and leaves the window unchanged. It does not claim that the scan completed.

## Check your work

Run the focused agent tests from `src/engagement-agent`:

```powershell
uv run pytest tests/test_work_context.py tests/test_helpers.py
```

Expect both test files to pass. In `test_durable_scan_resumes_after_an_item_failure`, the first attempt stops after one item; a retry with the same ID finishes the scan, and the two expected follow-ups each exist once.

In a hosted test deployment that already includes this code:

1. In the Foundry playground, verify that your signed-in user can ask Work IQ about a recent test commitment. Ask the agent to run a work scan.
2. In the engagement storage account, inspect the `scans` row and `workscans` blobs. Expect `phase=done`, source data in the blobs, and one follow-up for the test commitment. If this isn't the first scan, `since` should match the last completed scan's `until`.
3. If Work IQ returns a consent link, check that the row records the blocker and the scan window doesn't advance. Complete consent and ask for another scan. The interactive tool reuses the unfinished scan ID.

Keep the Functions work-scan timer disabled. Your interactive Work IQ consent doesn't establish access for the worker's managed identity.

## Troubleshooting

| Symptom | Check |
|---|---|
| The scan pauses before querying activity | Check `blocker` on the `scans` row and complete the Work IQ consent flow |
| A retry starts at the beginning | Reuse the same scan ID and confirm that the table checkpoint was written |
| A source is processed twice | Compare the normalized title, date, and participant list used in the SHA-256 source key |
| A scan in `apply` phase fails immediately | Check that its extracted item blob still exists |

## Next step

The scan's extractor receives untrusted email, chat, and transcript content. [Step 15](15-add-helper-agents.md) moves that work into an Agent Framework helper with only the Work IQ read tool and adds injection eval cases.
