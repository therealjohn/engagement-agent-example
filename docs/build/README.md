# Build along

These stages build the customer engagement agent one capability at a time. Each stage ends with something you can run and check before moving on. The completed sample in this repository is the result of all stages; if you only want to adapt it, use the [reference](../reference/README.md) instead.

## Stages

| # | Stage | What you can do at the end | Status |
|---|---|---|---|
| 1 | [Set up your workspace](01-set-up-workspace.md) | A Foundry project with a model deployment, signed-in tools, and a private data folder outside the repository. | Written; not yet tested end to end |
| 2 | [Run a daily review on sample data](02-run-daily-review.md) | Scaffold the agent with `azd`, run it locally on synthetic accounts, and get a plan in your private output folder: which conversations need attention, why, and the proposed next step. The file holds the same message Teams will show later. Nothing is sent or scheduled. | Guide written; code tested offline (19 tests); live model run not yet tested |
| 3 | [Use your own data privately](03-use-private-data.md) | Enter a few accounts in Inspector or import local exports, then run a review in an isolated data folder. | Written; not yet tested end to end |
| 4 | [Remember commitments between reviews](04-remember-commitments.md) | Explicitly accepted follow-ups, owners, due dates, and completion persist in SQLite; completed items stop triggering later reviews. | Guide written; implementation not started |
| 5 | [Deploy the agent to Foundry](05-deploy-to-foundry.md) | The agent runs as a hosted agent from a separate `hosted` azd environment. azd provisions a storage account; accounts, follow-ups, and plans live in Azure Table and Blob Storage, so every session and routine sees the same data. | Tested |
| 6 | [Add Foundry memory](06-add-memory.md) | Save instructions, preferences, and outcomes in a Foundry memory store, recall them across sessions, and inspect or delete entries. | Foundry backend exercised live from a local process; hosted path not yet verified |
| 7 | [Add the web app](07-add-web-app.md) | Review customers, activity, blockers, and follow-ups in a React app; chat with the agent while sharing the same engagement data. | Tested |
| 8 | [Add the Teams bot and daily routine](08-add-teams.md) | Install the personal bot, chat with the agent, send a message on request, and receive the weekday review summary in Teams. | Tested; see [decision 0005](../decisions/0005-review-surface.md) |
| 9 | [Add Microsoft 365 work context](09-add-work-context.md) | Connect Work IQ through a Foundry toolbox so the agent can read meetings, transcripts, chats, and email, and run a four-hour routine that maintains follow-ups, saves email drafts, and sends Teams reminders. | Written; code unit tested; Work IQ consent and routine identity not yet tested |
| 10 | Coordinate and schedule | Account-manager coordination and call scheduling, with the Microsoft 365 identity choice made explicit. | Planned |
| 11 | Observe and evaluate | Traces, outcome-based evaluations, and cost checks for ongoing operation. | Planned |

Stages after 2 may be reordered as we test. Status values: Planned, Written (instructions exist), Tested (followed end to end and confirmed working).

Optional after stage 6: [Use another memory service](other-memory-services.md) switches the same interface to Empirical and explains how to switch back. It does not change the stage numbering.

Deferred, with no stage number: [Polish the agent's voice and responses](polish-agent.md) is an implementation guide for response quality, pending work, and Teams cards, measured with Foundry evaluations. Its place in the build-along will be decided after the changes are tested end to end.

## What each stage contains

- The goal of the stage and what you will have at the end.
- Prerequisites, including results from earlier stages.
- The decision it depends on, with a link to its [decision record](../decisions/README.md).
- Steps, then a "Check your work" section with the expected result.
- Troubleshooting for problems seen while testing.
- Costs and cleanup for any Azure resources the stage creates.

## Conventions

- Commands are shown for PowerShell. Where Bash differs, both are shown.
- Values in angle brackets, such as `<resource-group>`, are yours to replace. Keep Foundry environment values in your local `azd` environment and customer data outside the checkout. Don't commit either.
- Azure services use Microsoft Entra ID. The optional external-memory guide uses an Empirical API key, kept in the ignored azd environment and a Foundry project connection, never in source control.
