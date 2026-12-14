# Build along

Build a customer engagement agent that remembers commitments, reviews work on a schedule, and asks before deleting records. Start with a local review on synthetic data, then add shared storage, user interfaces, and background execution. Follow the steps in order and check each result before moving on.

Keep the completed sample as a reference and make the tutorial changes in a separate workspace. Copy or adapt the named files as you add each feature. Deploying the sample's `azure.yaml` as-is brings in services from later chapters.

## Steps

| # | Step | Checkpoint |
|---|---|---|
| 1 | [Set up your workspace](01-set-up-workspace.md) | A Foundry model answers in the playground, and your data folder is outside your source directories. |
| 2 | [Run a daily review on sample data](02-run-daily-review.md) | The local agent saves a plan naming which synthetic accounts need attention and why. |
| 3 | [Use your own data privately](03-use-private-data.md) | A pilot review includes only your approved inputs and writes its plan to a separate folder. |
| 4 | [Remember commitments between reviews](04-remember-commitments.md) | An accepted follow-up survives restart; completing it stops it from triggering reviews. |
| 5 | [Deploy the agent to Foundry](05-deploy-to-foundry.md) | A hosted run reads engagement data from Azure Tables and saves its plan in Blob Storage. |
| 6 | [Add Foundry memory](06-add-memory.md) | A new conversation recalls a saved preference without the original chat history. |
| 7 | [Add the web app](07-add-web-app.md) | A note saved in agent chat appears on the web app's customer timeline. |
| 8 | [Add the Teams bot and daily routine](08-add-teams.md) | The bot answers in personal chat and delivers a scheduled review card. |
| 9 | [Add Microsoft 365 work context](09-add-work-context.md) | A consented Work IQ call returns customer evidence; rerunning the scan doesn't duplicate follow-ups. |
| 10 | [Improve responses with evals](10-improve-responses-with-evals.md) | A Foundry eval compares the same response cases before and after a fix. |
| 11 | [Record every run](11-record-every-run.md) | A run row shows its trigger and outcome; a retried review doesn't send another card. |
| 12 | [Require approval for irreversible actions](12-require-approval-for-irreversible-actions.md) | A record stays in place until you select **Delete** on its approval card. |
| 13 | [Add an event inbox and timers](13-add-an-event-inbox-and-timers.md) | A due check becomes an inbox event, and its completed run is linked in the ledger. |
| 14 | [Make the work scan durable](14-make-the-work-scan-durable.md) | An interrupted scan resumes from its checkpoint without duplicating a follow-up. |
| 15 | [Add helper agents](15-add-helper-agents.md) | A read-only helper summarizes Work IQ results; code validates extracted proposals before any write. |
| 16 | [Deliver through an outbox](16-deliver-through-an-outbox.md) | A proactive message waits during quiet hours and is sent on a later run when due. |
| 17 | [Manage context and cost](17-manage-context-and-cost.md) | The web app shows recent token usage, and a long Teams chat retains a summary of older turns. |

[Make the agent always on](always-on-overview.md) shows how the run ledger, approvals, inbox, and outbox fit together before you start step 11.

After step 6, optionally [switch to another memory service](other-memory-services.md). To configure an existing sample deployment, use the [configuration reference](../reference/configuration.md).

## Conventions

- Commands are shown for PowerShell. Where Bash differs, both are shown.
- Values in angle brackets, such as `<resource-group>`, are yours to replace. Keep Foundry environment values in your local `azd` environment and customer data outside the checkout. Don't commit either.
- Azure services use Microsoft Entra ID. The optional external-memory guide uses an Empirical API key, kept in the ignored azd environment and a Foundry project connection, never in source control.
