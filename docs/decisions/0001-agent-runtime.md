# Choose an agent runtime

The engagement review needs application code to read shared records, select candidates, validate model output, and enforce approvals. A [Foundry hosted agent](https://learn.microsoft.com/azure/foundry/agents/concepts/hosted-agents) keeps that logic in Python and gives it a managed endpoint and Entra identity. Foundry hosts the container and handles its lifecycle; your code still owns the review rules and writes.

## What that means for this sample

- Run the Python agent locally against a Foundry model before deploying it. Test review rules, state transitions, and approval handlers without a live model.
- Use Responses for web chat and worker calls, and Activity for the personal Teams bot. The deployed agent uses its own identity to access the [shared Azure storage account](0002-engagement-state-store.md).
- Keep accounts, commitments, and follow-ups outside hosted sessions. A new session must see the same records even when it doesn't have the original chat history.
- Start the weekday review with a [Foundry routine](../build/08-add-teams.md) while adding Teams. Replace that routine with the [Functions worker and inbox](0011-event-inbox-and-worker.md) when you need pausable timers, event deduplication, and recovery across interruptions.

## When another approach fits

| Option | When to use it |
|---|---|
| [Prompt agent](https://learn.microsoft.com/azure/foundry/agents/concepts/prompt-agents) | Configure a model, instructions, and managed tools without packaging your own agent server. If your application needs custom validation or approval handlers, keep that code in a trusted tool or application rather than relying on instructions. |
| [Prompt agent with the Microsoft Copilot harness](https://learn.microsoft.com/azure/foundry/agents/how-to/use-tools-skills-copilot-harness) | Use managed tools and skills for open-ended work. This sample needs narrow CRM tools and a shared ledger rather than a general shell or file workspace. |
| Direct [Responses API](https://learn.microsoft.com/azure/foundry/agents/quickstarts/responses-api) calls | Keep orchestration in your own existing application when you don't need a separately hosted agent or an Activity endpoint. Your application handles schedules, persistence, and approval. |

[Microsoft Agent 365](https://learn.microsoft.com/azure/foundry/agents/concepts/agent-365-integration) isn't required to run this sample. The sample reads Microsoft 365 data through [delegated Work IQ access](0008-work-context.md) and doesn't need its own mailbox or calendar.
