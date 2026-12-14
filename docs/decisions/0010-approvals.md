# Approvals for irreversible actions

Let the model request a delete, but let application code apply the user's decision. Storing the exact request means an approval still works after a restart without trusting a chat reply or resuming the model.

## Requirements

| Requirement | Reason |
|---|---|
| Model-requested deletes require a decision from the user | Prompt instructions alone can't prevent a mistaken interpretation or instructions in untrusted content from triggering a delete. |
| Approval works in Teams and the web app | Both are review surfaces. |
| Approvals survive restarts and expire | A request in a Teams card may be answered hours later, after the container has restarted. |
| The decision is applied by code | The model must not be able to approve its own request. |

## Decision

The seven model-facing delete tools store requests in `pendingactions` (Azure Tables) or `pending_actions` (SQLite). Each request has a deadline (24 hours by default), the originating run ID, and the exact operation and record ID. The run records a `deferred` outcome.

The card's **Delete** and **Keep** buttons call a code handler. Teams verifies the original personal chat and sender. The web API relies on the sample's existing single-owner authentication. The handler conditionally changes the pending row using an ETag or an SQLite update restricted to pending rows. Only the winning approval calls the fixed executor with the stored arguments. Python and TypeScript share a test contract for the allowed tools and arguments.

## Options considered

| Option | Decision |
|---|---|
| Durable pending action rows with card decisions | Chosen. Survives restarts, works on both surfaces, and leaves an audit trail. |
| Agent Framework `approval_mode="always_require"` | Rejected for this step. Clients would have to retain and resume the original run; neither chat surface needs to do that with a stored request. |
| Stronger instructions | Rejected. The model isn't the authority on whether the user approved. |
| A classifier that decides which actions need approval | Not used for deletion. Application code already knows which operations remove records. |

## Consequences

- Deleting takes two steps for the user. The approval card shows what will be deleted, including related records.
- The web app's direct CRM delete buttons are explicit user actions and keep their existing behavior.
- A decision doesn't start a new run. If execution fails or stops before recording the result, inspect CRM before making a new request. The handler doesn't replay the deletion.
- [Step 13](../build/13-add-an-event-inbox-and-timers.md) publishes recorded decisions as inbox events. The resulting run can't replay the deletion.
