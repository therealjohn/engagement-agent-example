# Durable work scan

A retry shouldn't start from scratch after a scan has already saved a follow-up. Persist each phase and derive record IDs from the source so a retry can resume from the last checkpoint without creating the same record again.

## Requirements

| Requirement | Reason |
|---|---|
| A retried scan continues where it stopped | Foundry's [resilience guidance](https://learn.microsoft.com/azure/foundry/agents/concepts/long-running-agent-resilience) reenters the handler from the start with no in-memory state. |
| A source item creates at most one follow-up | A write might finish before its checkpoint updates. A stable record ID makes that gap recoverable. |
| The model judges content; code controls the procedure | Retrying a step needs a predictable order and a record of what already finished. |
| Progress can be inspected outside the agent | Use the stored phase and cursor to diagnose interruptions without relying on an in-memory session. |

## Decision

The scan is the `run_work_scan` tool. It records phase and cursor in a `scans` table, saves Work IQ answers and extracted items in the `workscans` Blob container, and stores processed source keys in a `processed` table with an expiry value. The source key is computed from area, normalized title, date, and sorted participants. Follow-up, evidence-note, and draft IDs derive from the source key, which makes those writes idempotent even if the checkpoint is behind. The scan window advances only when the scan completes.

Manual scans reuse the current unfinished scan ID. A worker can pass its inbox event ID to resume the same scan, but the work-scan timer stays disabled until the worker's Work IQ identity is verified. For now, run scans in an interactive session with Work IQ access.

## Options considered

| Option | Decision |
|---|---|
| Code-driven scan with Tables checkpoints and deterministic IDs | Chosen and implemented. Uses the existing storage account and is tested with an injected interruption. |
| Keep the prompt procedure, record each item as it's handled | Rejected. Still depends on model-built keys and on the model following the order. |
| Foundry durable state store for checkpoints | Rejected. Hosted only, user isolation doesn't work locally, and the web app can't read it. |
| Durable Functions orchestration in the step 13 Function app | Not chosen. Activities would need Work IQ, which the Function identity probably can't use. Reconsider if the scan moves out of the agent. |
| Agent Framework Durable Extension or Temporal | Not chosen. A new runtime for one procedure. |

## Consequences

- The scan instructions tell the agent to call `run_work_scan` and report its result.
- `start_work_scan`, `finish_work_scan`, `add_follow_up_from_work_context`, and `complete_follow_up_from_work_context` leave the agent's tools.
- Source-key normalization can still split one real item into two keys if titles differ beyond punctuation and case. The fix is in code, not the prompt.
