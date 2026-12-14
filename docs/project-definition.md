# Customer engagement workflow

A customer follow-up can stay open for days after the chat where it was agreed. Engagement Agent stores that commitment with its owner, due date, and status. On the next review, it can flag the overdue item or skip it if someone already completed it. That continuity across runs is the value of a persistent agent.

## One goal, many runs

The ongoing goal is to keep priority customer conversations moving. Reviewing an overdue commitment, drafting a response, or checking an account again tomorrow are individual tasks. Their value depends on what happened before: checking an account twice doesn't help if nothing changed, and a draft isn't a completed follow-up.

The agent is **persistent** because the next run reads the same ledger. It becomes **proactive** when a due timer starts a review or customer check without a chat prompt. It feels **always on** because it can respond to that work between conversations, even though it doesn't keep a model running while it waits.

## What a review looks like

1. The agent loads accounts, signals, and open commitments from the engagement ledger. Code selects accounts with overdue work, a signal at or above its threshold, or no upcoming engagement.
2. The model proposes a next step or a reason to wait using the account's evidence. For example, an overdue security questionnaire might need an owner to confirm a send date before the rollout call.
3. Code checks the proposed outcomes and saves a plan. When you accept or complete a follow-up, the ledger preserves the change for the next run. The same records are available in the web app and Teams.

A useful review gives each priority account a justified next action or a reason to wait. It doesn't reward the agent for finding more meetings to schedule. With [Work IQ](build/09-add-work-context.md), the agent can also use consented Microsoft 365 context to draft email or propose a meeting. You send the email or invitation yourself.

## What Foundry and Azure provide

| What the sample needs | How it gets it |
|---|---|
| Run custom Python review and approval logic without operating an agent server | [Foundry Agent Service](https://learn.microsoft.com/azure/foundry/agents/concepts/hosted-agents) hosts the container, exposes its endpoints, and assigns an Entra identity. Your code still decides what to review, what to save, and what needs approval. |
| Share records across runs and interfaces | [Azure Table Storage and Blob Storage](reference/architecture.md) keep the ledger and review plans outside individual conversations. Start with JSON and SQLite when you only need to exercise the local workflow. |
| Start work when no one is in chat | An [Azure Functions worker](build/13-add-an-event-inbox-and-timers.md) turns due timers into durable inbox events. It checks which work is pending and uses the run ledger to avoid replaying a completed run. |
| Inspect records and correct the agent | A [web app on Azure Container Apps](build/07-add-web-app.md) serves the browser and API together. The API uses a managed identity to access the same ledger as the agent, without giving Azure credentials to browser code. |

[Run a daily review on synthetic data](build/02-run-daily-review.md) to see the basic loop before deploying it. Use the [architecture reference](reference/architecture.md) if you're adapting the completed sample.
