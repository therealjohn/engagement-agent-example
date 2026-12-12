# 8. Add the Teams bot and daily routine

**Status:** Implemented, deployed, and tested.

At the end of this step, you can chat with your hosted agent in a one-to-one Microsoft Teams conversation. The agent can also send a message on request, and a Foundry routine runs the weekday engagement review and sends its summary to that conversation.

Each person deploys their own bot and creates their own routine. The Teams chat reference and a short chat history are stored outside the hosted agent session so a routine or a new conversation can use them. Teams history is separate from the web app's chat threads.

This step assumes the hosted agent and Azure storage from [step 5](05-deploy-to-foundry.md), memory from [step 6](06-add-memory.md), and the web app from [step 7](07-add-web-app.md). The review-surface decision is [0005](../decisions/0005-review-surface.md).

## What azd and Foundry provide

The Foundry `azure.ai.agents` extension recognizes the agent's Activity protocol declaration. Deploying the agent creates a single-tenant Azure Bot, enables its Teams channel, and generates a personal Teams app package. You sideload that package for your own Teams account; this sample does not publish an app to an organization catalog.

The `azure.ai.routines` extension reads the `daily-review` service from `azure.yaml` and creates or updates the routine in the Foundry project. The routine invokes the agent over its Responses protocol.

```mermaid
flowchart LR
    U[You in Teams] <-->|Activity messages| B[Azure Bot]
    B <--> A[Hosted agent<br>Activity + Responses]
    R[Weekday Foundry routine] -->|Responses request| A
    A -->|Adaptive Card| B
    A <--> S[(Azure Tables<br>engagement data + Teams reference)]
    R <--> S
```

The Activity protocol handles Teams messages and proactive sends. The Responses protocol remains available to the web app and routines. They run in the same agent process, but each turn can start in a different hosted session. The table-backed conversation reference makes proactive sends possible across those sessions.

## Before you start

- Complete steps 5 through 7 and select the `hosted` azd environment.
- You are signed in with `azd auth login` and `az login`.
- You can deploy the hosted agent and provision resources in its project resource group. The postdeploy hook grants the agent identity access to storage; step 5 describes its role requirements.
- Your Teams tenant permits personal custom-app uploads. If the **Upload a custom app** option is unavailable, ask your Teams administrator about the tenant's app setup policy.
- Run commands from the repository root unless a step says otherwise.

## Step 1: Add the Activity protocol and Teams handlers

The dependency is declared in `src/engagement-agent/pyproject.toml`:

```toml
"azure-ai-agentserver-activity>=1.0.0"
```

`main.py` composes `ResponsesHostServer` with `ActivityAgentServerHost`. It builds the agent once, registers the Teams handlers through `teams.attach`, and starts both protocols. Keep the existing Responses protocol; the web app and routine depend on it.

`engagement/teams.py` registers:

- A `conversationUpdate` handler that saves the Teams conversation reference when the bot is added and sends a welcome.
- A `message` handler that saves the latest reference, runs the agent with recent Teams text history, and replies in the conversation.
- The `send_teams_message` tool, which the agent can use when asked to message you.

The latest 20 text messages are kept, with each text limited to 2,000 characters. The reference and history are stored together in row `owner` of the `teams` table. With local storage, the module uses `teams.json` under the private data root. With hosted storage, it uses Azure Table Storage.

The tool returns a clear message if no Teams conversation has been saved yet. Install the app and message it before testing a proactive send.

## Step 2: Declare the Activity protocol and storage table

The agent service in `azure.yaml` keeps Responses and adds Activity:

```yaml
protocols:
  - protocol: responses
    version: 2.0.0
  - protocol: activity
    version: 2.0.0
```

The Bicep storage module declares the `teams` table. If you have already deployed step 7, `azd provision` adds the table to the existing storage account. It does not create a separate Teams database.

The same service sets the name and descriptions that Teams shows for the app:

```yaml
activity:
  publish:
    agentDisplayName: Engagement Agent
    appVersion: 1.1.0
    shortDescription: Daily customer engagement reviews and follow-ups
    fullDescription: Reviews your customer engagements each weekday, tracks follow-ups and commitments, and answers questions about your accounts in Teams.
```

The `azd` deploy creates the Azure Bot and generates `appPackage.zip`, `.appPackage.zip.azd-generated`, and `TEAMS_APP_SETUP.md` next to the agent source. These generated files are git-ignored; do not commit them. The package that deploy generates is named after the agent (`persistent-agent-example`) and ignores `activity.publish`. Step 4 rebuilds it with `azd ai agent pack`, which applies the display name.

## Step 3: Add the scheduled routine

The `daily-review` service in `azure.yaml` uses the agent service and invokes it through the Responses API:

```yaml
requiredVersions:
  extensions:
    azure.ai.routines: '>=1.0.0'

services:
  daily-review:
    host: azure.ai.routine
    uses:
      - agent-framework-agent-basic-responses
    description: Weekday engagement review, sent to Teams
    enabled: true
    triggers:
      default:
        type: schedule
        cronExpression: "0 8 * * 1-5"
        timeZone: America/New_York
    action:
      type: invoke_agent_responses_api
      agentName: persistent-agent-example
      input: >-
        Run today's daily review and save the plan. Then call list_follow_ups
        and note any follow-ups due today or overdue. Finally, call
        show_status_update once with send_to_teams=true: one customer row
        with its status, a 1-2 sentence summary, and the top action or
        follow-up. Include accounts on wait and follow-ups due.
```

Change `timeZone` to an IANA time zone for your location. In the current routines extension, trigger fields such as `timeZone` are not expanded from azd environment variables; keep the chosen zone as a literal in `azure.yaml`. The extension also expects the camelCase property names shown above. Using `cron_expression`, `time_zone`, or `agent_name` causes routine deployment to fail validation.

The routine runs the review, checks follow-ups due today or overdue, and sends one Adaptive Card to your Teams chat. Edit the prompt to change the routine's work or message. This sample sends a weekday summary even when there are no new customer changes.

## Step 4: Provision and deploy

Confirm the `hosted` environment and required extensions:

```powershell
azd env list
azd env select hosted
azd extension list --installed
```

If `azure.ai.routines` is not installed, add it:

```powershell
$env:AZURE_DEV_USER_AGENT = 'microsoft_foundry_skill'
azd extension install azure.ai.routines
```

Provision the new table and deploy the agent:

```powershell
$env:AZURE_DEV_USER_AGENT = 'microsoft_foundry_skill'
azd provision --no-prompt
azd deploy agent-framework-agent-basic-responses --no-prompt
```

Deploying the agent registers its Activity endpoint with the Azure Bot and writes a Teams package named after the agent. Rebuild the package so Teams shows **Engagement Agent**:

```powershell
azd ai agent pack agent-framework-agent-basic-responses
```

The command overwrites `appPackage.zip` next to the agent source. Rerun it after each agent deploy, because deploy writes the agent-named package again. To update an app you already installed, raise `appVersion` before packing; Teams only accepts a package with a higher version. The postdeploy hook grants the hosted agent's identity its storage roles. The Bot Service and package are managed by the azd Foundry agent extension; do not create a second bot or hand-author an app package for this sample.

Deploy the declarative routine:

```powershell
$env:AZURE_DEV_USER_AGENT = 'microsoft_foundry_skill'
azd deploy daily-review --no-prompt
azd ai routine show daily-review
```

The routine service is upserted by `azd deploy`. Removing it from `azure.yaml` alone does not delete the routine in Foundry.

## Step 5: Sideload the personal app

Open the generated setup guide at `src/engagement-agent/TEAMS_APP_SETUP.md` for the bot name and package location. In Teams:

1. Open **Apps** > **Manage your apps** > **Upload an app**.
2. Select **Upload a custom app** and choose `src/engagement-agent/appPackage.zip`.
3. Add and open the app in a personal chat.
4. Send a message such as: "What follow-ups are open?"

The first conversation update or message saves the conversation reference. The agent can now send proactive messages to this chat. The package is scoped for your personal install; it is not published to the organization app catalog.

If your tenant has disabled custom app upload, an administrator must enable the appropriate Teams app policy. The generated `TEAMS_APP_SETUP.md` also describes an optional installation path with the Microsoft 365 Agents Toolkit CLI.

## Step 6: Verify both directions

The screenshots use fictional accounts and show the bot's default deployment name, `persistent-agent-example`. [Repack the Teams app](#step-4-provision-and-deploy) to display **Engagement Agent**.

### Teams to agent

In the personal chat:

1. Ask "What follow-ups are open?" and confirm the agent responds.
2. Ask "Add a note to Adventure Works that we agreed to review the rollout checklist on Friday." Confirm the web app shows the note on the customer's timeline.
3. Ask "Send me a Teams message saying the chat is connected." Confirm the tool reports success and the message arrives in the chat.

You can also ask what's blocking a rollout. In this example, the agent uses Fabrikam's account records to identify an overdue security questionnaire and suggest next steps.

![Screenshot of a Teams chat identifying the security questionnaire blocking Fabrikam's rollout and suggesting follow-ups.](../assets/images/teams-account-status-chat.png)

The web app and Teams have separate chat histories, but changes to customer and engagement records are shared.

### Routine to Teams

Dispatch the routine once to test it without waiting for the next weekday schedule:

```powershell
$env:AZURE_DEV_USER_AGENT = 'microsoft_foundry_skill'
azd ai routine dispatch daily-review
azd ai routine run list daily-review --top 5
```

Confirm the run completed and a summary card arrived in the personal chat. If the card isn't delivered because no Teams chat is connected, message the bot, then dispatch again.

If Teams desktop notifications are enabled on Windows, you may see a preview before opening the chat.

![Screenshot of a Windows Teams notification previewing the daily review: Contoso needs attention, and Northwind can wait.](../assets/images/teams-daily-review-notification.png)

In the chat, the card shows why Contoso needs attention and highlights the next action and due date.

![Screenshot of the Teams Status summary card marking Contoso as Needs attention and highlighting the December 15 follow-up.](../assets/images/teams-daily-review-card.png)

The schedule uses the timezone configured in `timeZone`; the cron expression runs at 8:00 AM, Monday through Friday. For local checks that do not invoke Azure, run the agent suite:

```powershell
cd src/engagement-agent
uv run pytest -q
uv run ruff check .
```

## Troubleshooting

| Symptom | Check |
|---|---|
| `appPackage.zip` was not generated | Confirm the agent declares `protocol: activity` and redeploy the agent service. The package is generated during agent deployment, not routine deployment. |
| Teams replies do not reach the agent | Confirm the app is installed in a personal chat and the service deployed with Activity protocol 2.0.0. Check the Bot's messaging endpoint in the generated setup guide. |
| Proactive send says no chat is connected | Open the installed app and send it a message. The handler saves the reference on install and on each message. |
| Routine config says a property is unsupported | Use the camelCase keys `cronExpression`, `timeZone`, and `agentName` from this guide. |
| Routine says the timezone is invalid | Set `timeZone` to a valid IANA identifier such as `America/New_York`; do not use a Windows timezone name or an unresolved `${...}` expression. |
| `azd ai routine` is unknown | Install `azure.ai.routines` and use an azd version supported by the extension. |
| Teams does not show **Upload a custom app** | The tenant's Teams app setup policy may block personal sideloading. Ask a Teams administrator to enable it. |
| Agent deployment fails in the storage hook | Confirm `az login` uses the expected subscription and that the deployer can create role assignments. See [step 5](05-deploy-to-foundry.md#how-the-agent-gets-access). |

## Costs and cleanup

This step adds an Azure Bot and Foundry routine to the hosted deployment and one `teams` table to the shared storage account. Agent model calls and routine runs use Foundry resources; storage can incur charges. Review current service pricing for your region and usage.

To stop scheduled runs, disable or delete the routine:

```powershell
$env:AZURE_DEV_USER_AGENT = 'microsoft_foundry_skill'
azd ai routine disable daily-review
azd ai routine delete daily-review --force
```

Deleting the `daily-review` service from `azure.yaml` is not enough to remove the remote routine. Removing the Azure Bot requires tearing down the azd deployment resources; do not remove the shared storage account if you need the agent or web app's engagement data.

## Next step

[Step 9](09-add-work-context.md) connects Microsoft 365 work context through Work IQ and adds a four-hour work scan. The [polish guide](polish-agent.md) is deferred and has no step number.
