# Review in Teams

Use a personal Teams bot when the review should reach you without a prompt and you want to reply in the same chat. A local Markdown plan is enough while developing; a one-way webhook can deliver an update but can't receive a correction or approval.

## Options evaluated

| Option | How it works | Fit |
|---|---|---|
| Markdown file in the private output folder | The agent writes `plan-<date>.md`; you open it. | Simplest and fully local, but nothing tells you a plan exists and corrections need a separate command. Kept as the local preview (see below). |
| Chat in the Foundry playground or a terminal | You ask the agent for today's plan. | Fine for development. Requires you to remember to ask, and the playground is a developer tool, not a daily work surface. |
| **Native Activity protocol and personal Teams app** | The hosted agent accepts Teams activities through the Activity protocol. azd creates the Azure Bot and a personal app package; the owner sideloads it. | **Chosen.** It supports both inbound messages and proactive sends from the agent. |
| Teams channel post through a Workflows webhook | The agent posts a message to a channel through an incoming webhook. | Push with little setup, but one-way: replies don't reach the agent, so approvals and corrections don't work. The webhook URL is also a secret to manage. |

## Decision

The hosted agent exposes Responses for the web app and background worker and Activity for Teams. The `azd` Foundry extension creates the Azure Bot and its personal app package. Sideload it and send the bot a message so the agent has a conversation reference for proactive delivery.

### How the plan reaches you

1. **Chat.** Teams messages arrive over Activity. The handler saves the conversation reference, sends the message and recent Teams text history to the agent, and replies in the same chat.
2. **Proactive message on request.** The agent's `send_teams_message` tool sends a message to the saved personal conversation. If no conversation has been saved yet, the tool explains that the user needs to open the bot first.
3. **Scheduled summary.** [Add Teams](../build/08-add-teams.md) with a Foundry routine, then [switch to an inbox timer](../build/13-add-an-event-inbox-and-timers.md) when you add durable background work. The deployed sample uses the Functions worker's timer rather than requiring both schedules.
4. **Correct the ledger.** The user can reply in Teams with a correction or ask the agent to add a note. These changes use the same engagement data as the web app.

### Before Teams exists: local preview

Steps 2 to 4 run locally. The agent writes the plan to `ENGAGEMENT_DATA_ROOT/output/plan-<date>.md`. The Teams bot requires a hosted deployment because Azure Bot Service must reach the agent's Activity endpoint.

## Consequences

- Each deployment has one Teams conversation owner, matching the sample's single-owner storage model. Multi-user chat routing and data partitioning are not implemented.
- The conversation reference and recent history are stored in the `teams` table, separate from the web app's chat threads. The hosted agent [summarizes older turns](../build/17-manage-context-and-cost.md) to keep them available without replaying all their text.
- The personal app package is generated during agent deployment and is not committed to the repository. Tenant policy may restrict sideloading custom apps.
- Use [the Teams walkthrough](../build/08-add-teams.md#step-6-verify-both-directions) to check both an incoming chat message and a proactive review card.

## Sources

- [Publish agents to Microsoft Copilot and Microsoft Teams](https://learn.microsoft.com/azure/foundry/agents/how-to/publish-copilot)
- [Publish agents to Microsoft 365 and Teams by using the REST API](https://learn.microsoft.com/azure/foundry/agents/how-to/publish-copilot-virtual-network)
- [Native Activity protocol for Foundry hosted agents](https://learn.microsoft.com/azure/foundry/agents/concepts/native-activity-adapter)
- [Send proactive messages (Teams platform)](https://learn.microsoft.com/microsoftteams/platform/bots/how-to/conversations/send-proactive-messages)
- [Declarative Foundry routines with azd](https://learn.microsoft.com/azure/developer/azure-developer-cli/azd-schema)
