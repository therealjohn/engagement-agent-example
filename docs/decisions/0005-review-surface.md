# 0005: Review surface

**Status:** Verified on 2026-12-11. The sample uses a personal Teams app over the native Activity protocol and a Foundry routine for scheduled delivery. The web app is [stage 7](../build/07-add-web-app.md); Teams is [stage 8](../build/08-add-teams.md).

**Evidence checked:** Microsoft Learn pages listed under [Sources](#sources), read on 2026-12-10.

## Question

Where do you read the daily engagement plan, and where do you approve or correct it?

## What this use case requires

| Requirement | Why it matters here |
|---|---|
| The plan reaches you without you asking | The weekday routine delivers the review summary to the personal Teams chat. |
| You can ask and correct in the same place | Teams messages reach the agent, which can read and change the engagement ledger using its tools. |
| Customer data stays in your tenant | Plans contain account names and telemetry. Teams messages stay in your Microsoft 365 tenant, unlike a public webhook or third-party chat tool. |
| Testable before deployment | Stages 2 to 4 run on your machine, where Teams can't reach the agent. |

## Options evaluated

| Option | How it works | Fit |
|---|---|---|
| Markdown file in the private output folder | The agent writes `plan-<date>.md`; you open it. | Simplest and fully local, but nothing tells you a plan exists and corrections need a separate command. Kept as the local preview (see below). |
| Chat in the Foundry playground or a terminal | You ask the agent for today's plan. | Fine for development. Requires you to remember to ask, and the playground is a developer tool, not a daily work surface. |
| **Native Activity protocol and personal Teams app** | The hosted agent accepts Teams activities through the Activity protocol. azd creates the Azure Bot and a personal app package; the owner sideloads it. | **Chosen.** It supports both inbound messages and proactive sends from the agent. |
| Teams channel post through a Workflows webhook | The agent posts a message to a channel through an incoming webhook. | Push with little setup, but one-way: replies don't reach the agent, so approvals and corrections don't work. The webhook URL is also a secret to manage. |

## Decision

Use **Microsoft Teams** as the personal review surface. The hosted agent exposes both Responses and Activity protocols. The azd Foundry agent extension creates the Azure Bot and a generated personal app package; the owner sideloads the app. A declarative Foundry routine invokes the agent over Responses on a weekday schedule.

### How the plan reaches you

1. **Chat.** Teams messages arrive over Activity. The handler saves the conversation reference, sends the message and recent Teams text history to the agent, and replies in the same chat.
2. **Proactive message on request.** The agent's `send_teams_message` tool sends a message to the saved personal conversation. If no conversation has been saved yet, the tool explains that the user needs to open the bot first.
3. **Scheduled summary.** The `daily-review` routine runs on weekdays, asks the agent to create the daily plan and list due or overdue follow-ups, then directs the agent to send one concise summary using the same tool.
4. **Correct the ledger.** The user can reply in Teams with a correction or ask the agent to add a note. These changes use the same engagement data as the web app.

### Before Teams exists: local preview

Stages 2 to 4 run locally. The agent writes the plan to `ENGAGEMENT_DATA_ROOT/output/plan-<date>.md`. The Teams bot requires a hosted deployment because Azure Bot Service must reach the agent's Activity endpoint.

## Consequences

- Each deployment has one Teams conversation owner, matching the sample's single-owner storage model. Multi-user chat routing and data partitioning are not implemented.
- The conversation reference and the latest 20 text messages (each capped at 2,000 characters) are stored in the `teams` table, not in a hosted session or the web app's chat threads.
- The personal app package is generated during agent deployment and is not committed to the repository. Tenant policy may restrict sideloading custom apps.
- The routine sends its configured summary each weekday; change its prompt if you want different content or delivery behavior.
- The schedule's IANA timezone is a literal in `azure.yaml` because the current routines extension does not expand azd variables in trigger fields.

## Verification

The sample has been deployed and the owner confirmed both interactive Teams messages and the proactive routine message work. Automated tests cover conversation-reference round trips in local and Azure Table backends, history retention and text limits, and the response when no Teams chat has been connected.

## Sources

- [Publish agents to Microsoft Copilot and Microsoft Teams](https://learn.microsoft.com/azure/foundry/agents/how-to/publish-copilot)
- [Publish agents to Microsoft 365 and Teams by using the REST API](https://learn.microsoft.com/azure/foundry/agents/how-to/publish-copilot-virtual-network)
- [Native Activity protocol for Foundry hosted agents](https://learn.microsoft.com/azure/foundry/agents/concepts/native-activity-adapter)
- [Send proactive messages (Teams platform)](https://learn.microsoft.com/microsoftteams/platform/bots/how-to/conversations/send-proactive-messages)
- [Declarative Foundry routines with azd](https://learn.microsoft.com/azure/developer/azure-developer-cli/azd-schema)
