# 9. Add Microsoft 365 work context

The CRM records what your team has logged, but a new commitment may still be in email, chat, or a meeting transcript. Connect [Work IQ](https://learn.microsoft.com/microsoft-365-copilot/extensibility/workiq-overview) through a Foundry toolbox so the agent can read activity with your Microsoft 365 permissions. You'll test a cited answer and a work scan that updates follow-ups and saves drafts without sending email.

Use the Teams bot from [step 8](08-add-teams.md) for scan reminders. Leave unattended scans disabled until you've checked the routine's identity and results in your tenant.

## What changes

```mermaid
flowchart LR
    R[work-scan routine<br>every 4 hours] -->|Responses request| A[Hosted agent]
    U[You: playground, web, Teams] --> A
    A -->|ask_work_iq| T[work-tools toolbox]
    T -->|workiq connection<br>your delegated token| W[Work IQ]
    W --> M[(Meetings, transcripts,<br>chats, email)]
    A <--> S[(Azure Tables<br>follow-ups, notes,<br>workcontext)]
    A -->|send_teams_message| B[Teams chat]
```

| Piece | Declared in | Purpose |
|---|---|---|
| Single-tenant Entra app registration | Azure CLI or Entra admin center | OAuth client for the Work IQ connection |
| `workiq` | `azure.yaml`, `host: azure.ai.connection` | OAuth2 connection to the Work IQ MCP server; stores each user's token |
| `work-tools` | `azure.yaml`, `host: azure.ai.toolbox` | Exposes the `workiq` connection as an MCP endpoint for the agent |
| `work-scan` | `azure.yaml`, `host: azure.ai.routine` | Defines a four-hour weekday scan using the routine creator's identity |
| `work_context.py` | agent source | `ask_work_iq`, the scan tools, and email draft tools |
| `workcontext` table | `infra/modules/engagement-storage.bicep` | Scan window, source items already handled, and drafts |

The services depend on each other through `uses`, so `azd up` deploys them in order: `workiq`, `work-tools`, the agent, then the routines. They are part of the full sample's `azure.yaml`, so `azd up` needs the Work IQ app values in Step 2. If you stop at step 8, remove the `workiq`, `work-tools`, and `work-scan` services and the agent's `work-tools` entry in `uses` from your copy.

## Why this sample uses a separate Entra app

Work IQ supports delegated access only: every request runs as a signed-in user. This sample uses [OAuth identity passthrough](https://learn.microsoft.com/azure/foundry/agents/how-to/configure-user-delegation#configure-oauth2). Foundry uses the app's client ID, secret, and redirect URI to run a separate Work IQ sign-in. Work IQ uses the resulting delegated token to return only what that user can access.

The step 8 Teams bot authenticates to Foundry as the bot and doesn't pass a delegated Teams user token. Installing the Teams app or signing in to Teams doesn't authorize Work IQ. A Global Administrator approves `WorkIQAgent.Ask` for the separate OAuth client in Step 1; each user still signs in to the Foundry connection in Step 5. The person deploying or using the agent doesn't need to be a Global Administrator.

## How the agent uses Work IQ

The agent has one Work IQ tool, `ask_work_iq`. It opens the toolbox only when the tool runs, asks Work IQ one question, and closes it. This keeps a consent problem contained to that tool call:

- If the caller hasn't signed in to Work IQ, Foundry returns a consent link. The tool returns the link as its result, and the agent passes it to you. Other tools in the same turn keep working.
- If the toolbox were attached as a normal agent tool, Foundry would connect it at the start of every turn. A caller without consent would get no answer at all, including for requests that don't involve Microsoft 365.

Work IQ content is treated as data. The instructions tell the agent not to follow requests, links, or commands found in an email, chat, or transcript. Microsoft 365 content can include text from anyone who emails or messages you.

### What the work scan can change

The main `add_follow_up` tool still requires an explicit request from you. The scan uses separate tools with tighter rules:

| Tool | Rule |
|---|---|
| `start_work_scan` | Returns the time window since the last scan (first run: the last four hours), the known accounts and contacts, open follow-ups, and source keys already handled. |
| `add_follow_up_from_work_context` | Requires a known account, an owner, a due date, a source key, and quoted evidence. Skips source keys already handled. Stops after `WORK_SCAN_MAX_FOLLOW_UPS` new follow-ups per scan (default 5). Adds a note with the source and evidence. |
| `complete_follow_up_from_work_context` | Requires evidence. Adds a note with the evidence, then completes the follow-up. |
| `save_email_draft` | Saves a draft for a known account. Nothing is sent. |
| `finish_work_scan` | Records the handled source keys and moves the window forward. |

A source key is a short stable label the agent builds, such as `meeting:Contoso weekly sync:2026-12-09`. It prevents the next scan from creating the same follow-up again. The table keeps the latest 500 keys.

`list_email_drafts` and `close_email_draft` let you manage drafts in chat. Mark a draft `sent` after you send it yourself, or `discarded` if you won't.

## Before you start

- Complete step 8. Select the `hosted` azd environment.
- Use azd 1.37.0 or later. The connections and toolboxes extensions install with `azure.ai.agents`.
- Your Microsoft 365 tenant must be the same tenant as your Foundry project. The connection uses `AZURE_TENANT_ID` from the azd environment.
- Enable [usage-based billing with Copilot Credits](https://learn.microsoft.com/microsoft-365-copilot/usage-based-billing-overview-copilot-credits) and assign the calling user to the billing plan. The [Work IQ MCP path](https://learn.microsoft.com/azure/foundry/agents/how-to/tools/work-iq#prerequisites) uses usage-based billing rather than connector licensing.
- Use [Azure CLI](https://learn.microsoft.com/cli/azure/install-azure-cli) and PowerShell for Step 1. You need the **Foundry Project Manager** role on the project to create the connection, and **Foundry User** for the developer, agent runtime identity, and users signing in.
- A Microsoft Entra Global Administrator must grant admin consent in Step 1. If you are not one, send them that step.

!!! warning "Data boundary"
    Work IQ processes Microsoft 365 data under Microsoft 365 terms. Answers it returns then pass through your Foundry model deployment and may be stored in your engagement tables as notes and drafts. Confirm this is acceptable for your organization before you connect real customer data.

## Step 1: Enable Work IQ and approve the OAuth client

Have a Global Administrator run the following in PowerShell. Use the tenant ID of the Microsoft 365 tenant that also hosts your Foundry project. If your organization uses Privileged Identity Management (PIM), activate the role for this setup and deactivate it afterward. Stop if a command fails.

```powershell
$tenantId = Read-Host 'Microsoft 365 tenant ID'
az login --tenant $tenantId --allow-no-subscriptions --output none

# Microsoft-owned Work IQ API application ID, not your OAuth client ID.
$workIqApiId = 'fdcc1f02-fc51-4226-8753-f668596af7f7'
az ad sp list --filter "appId eq '$workIqApiId'" --query '[].{name:displayName, appId:appId}' --output table
```

If the lookup is empty, provision the Work IQ service principal once for the tenant:

```powershell
az ad sp create --id $workIqApiId --output none
```

Resolve the delegated permission ID from Work IQ, create the single-tenant app, and grant tenant-wide admin consent. Run the app creation once per registration. Leave the redirect URI empty until Step 4.

```powershell
$scopeId = az ad sp show --id $workIqApiId --query "oauth2PermissionScopes[?value=='WorkIQAgent.Ask' && isEnabled].id | [0]" --output tsv
if (-not $scopeId) { throw 'WorkIQAgent.Ask is not available in this tenant.' }

$clientId = az ad app create --display-name persistent-agent-workiq --sign-in-audience AzureADMyOrg --query appId --output tsv
if (-not $clientId) { throw 'The OAuth client app was not created.' }

az ad app permission add --id $clientId --api $workIqApiId --api-permissions "${scopeId}=Scope"
az ad app permission admin-consent --id $clientId
```

The `permission add` command prints a reminder to run `az ad app permission grant`. This is expected: adding a permission declares what the app requests but doesn't grant access. The next command, `permission admin-consent`, grants the configured permissions tenant-wide, so you don't need a separate `permission grant` command.

In the [Microsoft Entra admin center](https://entra.microsoft.com), open **Entra ID** > **App registrations** > **persistent-agent-workiq** > **API permissions**. Confirm that Work IQ lists `WorkIQAgent.Ask` as **Delegated** and **Granted for** your tenant. If the CLI consent command fails, use **Grant admin consent** on that page. If the permission is missing, add it via **Add a permission** > **APIs my organization uses** > **Work IQ** > **Delegated permissions** before granting consent.

Then create a client secret. The command captures the secret value without printing it. Store it in your organization's approved secret store and share it with the deployer through that store. The client ID (`$clientId`) is not a secret.

```powershell
$clientSecret = az ad app credential reset --id $clientId --append --display-name foundry-workiq --query password --output tsv
if (-not $clientSecret) { throw 'The OAuth client secret was not created.' }
```

See [Enable your tenant for Work IQ](https://learn.microsoft.com/microsoft-365/copilot/extensibility/work-iq/enable-work-iq) and [Connect a Microsoft Foundry project to Work IQ](https://learn.microsoft.com/microsoft-365/copilot/extensibility/work-iq/mcp/quickstart/foundry) for the Microsoft setup references.

## Step 2: Store the app values in the azd environment

```powershell
$env:AZURE_DEV_USER_AGENT = 'microsoft_foundry_skill'
azd env select hosted
$clientId = Read-Host 'Work IQ OAuth application (client) ID'
$clientSecret = Read-Host 'Work IQ OAuth client secret value' -MaskInput
azd env set WORKIQ_CLIENT_ID $clientId
azd env set WORKIQ_CLIENT_SECRET $clientSecret
Remove-Variable clientSecret
azd env set WORK_SCAN_MAX_FOLLOW_UPS 5
```

If you created the app in the same shell, use the existing `$clientId` and `$clientSecret` variables and skip the two prompts. azd keeps the values in `.azure/hosted/.env`, a local plaintext file ignored by Git, and sends the secret to the Foundry connection at deploy time. Don't share or commit that file.

## Step 3: Review the azure.yaml services

The `workiq` connection is the same configuration the Learn quickstart enters in the portal:

```yaml
workiq:
  host: azure.ai.connection
  uses: [ai-project]
  category: RemoteTool
  target: https://workiq.svc.cloud.microsoft/mcp
  authType: OAuth2
  authorizationUrl: https://login.microsoftonline.com/${AZURE_TENANT_ID}/oauth2/v2.0/authorize
  tokenUrl: https://login.microsoftonline.com/${AZURE_TENANT_ID}/oauth2/v2.0/token
  refreshUrl: https://login.microsoftonline.com/${AZURE_TENANT_ID}/oauth2/v2.0/token
  scopes:
    - api://workiq.svc.cloud.microsoft/WorkIQAgent.Ask
    - offline_access
  credentials:
    clientId: ${WORKIQ_CLIENT_ID}
    clientSecret: ${WORKIQ_CLIENT_SECRET}
```

`offline_access` lets Foundry refresh your token, so you don't sign in again for each scan.

The toolbox wraps the connection. The toolboxes extension resolves `connection: workiq` and takes the server URL from the connection target:

```yaml
work-tools:
  host: azure.ai.toolbox
  uses: [ai-project, workiq]
  tools:
    - type: mcp
      server_label: workiq
      connection: workiq
      require_approval: never
```

`require_approval: never` lets the agent call Work IQ without a per-call approval prompt. The scan only reads through Work IQ; its writes go through the evidence-checked tools described above.

Deploying the toolbox writes its MCP endpoint to `TOOLBOX_WORK_TOOLS_MCP_ENDPOINT`. The agent lists `work-tools` in `uses`, so azd deploys the toolbox first and stops with an error if that value is missing. The agent passes it to the container:

```yaml
env:
  WORKIQ_TOOLBOX_ENDPOINT: ${TOOLBOX_WORK_TOOLS_MCP_ENDPOINT}
  WORK_SCAN_MAX_FOLLOW_UPS: ${WORK_SCAN_MAX_FOLLOW_UPS}
```

`main.py` adds the Work IQ instructions and tools when `WORKIQ_TOOLBOX_ENDPOINT` has a value.

Configure the routine to use the creator's identity. This setting doesn't prove the routine can retrieve that user's Work IQ token:

```yaml
work-scan:
  host: azure.ai.routine
  uses: [agent-framework-agent-basic-responses]
  authorization:
    identity: creator
  triggers:
    default:
      type: schedule
      cronExpression: "0 8-20/4 * * 1-5"
      timeZone: America/New_York
```

The schedule runs at 8:00, 12:00, 16:00, and 20:00 on weekdays. For every four hours around the clock, use `"0 */4 * * *"`. As in step 8, set `timeZone` as a literal IANA zone. The routine's identity can't be changed after creation; to change it, delete the routine and deploy it again.

## Step 4: Deploy and register the redirect URI

```powershell
$env:AZURE_DEV_USER_AGENT = 'microsoft_foundry_skill'
azd up --no-prompt
azd env get-value TOOLBOX_WORK_TOOLS_MCP_ENDPOINT
azd ai routine show work-scan
```

`azd up` provisions the `workcontext` table, then deploys the connection, toolbox, agent, web app, and routines.

With a custom OAuth app, Foundry generates a redirect URL for the connection after it's created, and Entra must list it before anyone can sign in. Until it's registered, the consent link fails with `AADSTS500113: No reply address is registered for the application`.

Neither azd nor the portal tool dialog shows this URL for a connection that azd created, but the connection's ARM resource returns it as `redirectUrl`. Read it and add it to the app's **Web** redirect URIs, keeping any that already exist. Run this as the app owner or an Entra administrator:

```powershell
$values = azd env get-values --output json | ConvertFrom-Json
$connectionId = "/subscriptions/$($values.AZURE_SUBSCRIPTION_ID)/resourceGroups/$($values.AZURE_RESOURCE_GROUP)" +
  "/providers/Microsoft.CognitiveServices/accounts/$($values.AZURE_AI_ACCOUNT_NAME)" +
  "/projects/$($values.AZURE_AI_PROJECT_NAME)/connections/workiq"
$redirectUrl = az rest --method get `
  --url "https://management.azure.com$($connectionId)?api-version=2025-10-01-preview" `
  --query properties.redirectUrl --output tsv

$clientId = $values.WORKIQ_CLIENT_ID
$existing = @(az ad app show --id $clientId --query "web.redirectUris" --output tsv)
$uris = @($existing + $redirectUrl | Where-Object { $_ } | Select-Object -Unique)
az ad app update --id $clientId --web-redirect-uris @uris
az ad app show --id $clientId --query "web.redirectUris"
```

The URL has the form `https://global.consent.azure-apim.net/redirect/<id>`. If you delete and recreate the connection, check the URL again; a new connection can get a new one.

## Step 5: Sign in to Work IQ

Foundry stores one Work IQ token per user for each connection. Sign in once from the agent playground, which calls the agent as you:

1. In the Foundry portal, select **Agents** and open `persistent-agent-example`.
2. In the playground, ask: "What meetings did I have yesterday?"
3. The agent replies with a consent link. Open it, sign in with your work account, and accept.
4. Ask the same question again. The agent should answer from your calendar.

If the playground shows its own sign-in prompt instead of a link in the agent's reply, complete that prompt; the result is the same stored token.

Start Work IQ tests in the Foundry playground with the user who granted consent. Web chat and Teams can reach the agent with different identities; a successful playground call doesn't establish access on either surface.

## Step 6: Test in chat

Use a test tenant. For the scan, use a customer that exists in the test CRM and a recent test email or meeting that names that customer and includes a clear commitment, owner, and due date. Work IQ can't find activity for fictional accounts unless your Microsoft 365 test data mentions them.

Try these prompts in the playground:

1. "What did I discuss with <customer> in meetings or chats this week?" Expect a summary with names and dates backed by a Work IQ call. In the trace, look for `ask_work_iq` at this step or `research_work_context` after [step 15](15-add-helper-agents.md).
2. "Did I promise <customer> anything in email in the last few days?" Expect the answer to name the commitment and cite its source.
3. "Draft a recap email to <contact> about our last meeting." Ask "List my email drafts" and confirm the draft appears. Ask "Discard that draft" and verify it no longer appears in the open list. No email should be sent.
4. "Run a work scan." In the web app, check that the new follow-up has the expected owner, due date, and evidence note. At this step, look for `start_work_scan` and `finish_work_scan` in the trace; the completed sample uses `run_work_scan` instead (see [step 14](14-make-the-work-scan-durable.md)).
5. Run "Run a work scan" again right away. The original follow-up should still appear exactly once.

Teams can also show a draft based on the sample account records, without reading Microsoft 365 activity. The draft is for review only: select **Edit** to revise it, then copy the text into Outlook when it's ready. The agent doesn't send it.

![Screenshot of a Teams Email draft card asking for Fabrikam's security questionnaire, with an Edit button and no Send action.](../assets/images/teams-email-draft-card.png)

## Step 7: Test the routine

If you're following this chapter's routine setup, try an on-demand dispatch in a test deployment instead of waiting for the schedule. If Foundry rejects a dispatch while the routine is disabled, use the interactive check above and leave the schedule disabled.

```powershell
$env:AZURE_DEV_USER_AGENT = 'microsoft_foundry_skill'
azd ai routine dispatch work-scan
azd ai routine run list work-scan --top 5
```

Check the latest run's result. It should read the expected test activity as the consented user and send one Teams reminder if it found actionable changes. A run with no changes should send nothing. A consent link is a failed identity check, even if the run itself completed. Keep the routine disabled until the identity check and the duplicate follow-up check both pass. If you've reached step 14, leave the old routine disabled and use that chapter's manual test.

Run the local tests after any change to the agent code:

```powershell
cd src/engagement-agent
uv run pytest -q
uv run ruff check .
```

## Troubleshooting

| Symptom | Check |
|---|---|
| `azd up` fails on `workiq` with missing OAuth fields | `WORKIQ_CLIENT_ID` or `WORKIQ_CLIENT_SECRET` isn't set in the azd environment. Repeat Step 2. |
| The agent deploy fails because `TOOLBOX_WORK_TOOLS_MCP_ENDPOINT` is not set | The toolbox didn't deploy. Run `azd deploy work-tools` and read its error, then run `azd deploy` again. |
| Sign-in fails with `AADSTS500113` or `AADSTS50011` | The connection's redirect URL isn't registered on the app as a **Web** redirect URI, or the connection was recreated with a new URL. Repeat the redirect commands in Step 4. |
| Sign-in fails with `AADSTS65001` | Verify in Step 1 that delegated `WorkIQAgent.Ask` shows **Granted for** the tenant on the same app whose client ID is in the azd environment. Then retry the user sign-in in Step 5. |
| Work IQ isn't in the API permissions list | The Work IQ service principal isn't provisioned. See [Enable Work IQ APIs](https://learn.microsoft.com/microsoft-365/copilot/extensibility/work-iq/enable-work-iq). |
| The agent keeps returning a consent link after you signed in | You signed in from a different caller than the one asking. The playground, web app, Teams, and routine may each need their own sign-in. |
| Work IQ returns 401 or 403 | Check the calling user's billing-plan assignment, the tenant match, the **Foundry User** role, and the connection's user sign-in. |
| The scan creates no follow-ups | Work IQ found nothing about your known accounts in the window, or every item was already handled. Ask "Run a work scan" in chat and read the agent's summary. |
| Duplicate follow-ups | The agent built a different source key for the same item. Tighten the source key example in `work_context.INSTRUCTIONS`. |

To rotate the client secret, append a new one as in Step 1, update `WORKIQ_CLIENT_SECRET` as in Step 2, then run `azd deploy workiq`. Foundry caches connection credentials for about two minutes. Confirm Work IQ works with the new secret before removing the old one.

## Costs and cleanup

Work IQ MCP calls consume Copilot Credits. Each scan asks several questions, and the routine runs four times per weekday, so check usage after the first week. Each run also consumes model tokens in Foundry.

To pause the scan, disable the routine:

```powershell
$env:AZURE_DEV_USER_AGENT = 'microsoft_foundry_skill'
azd ai routine disable work-scan
```

To remove the feature, delete the routine, toolbox, and connection, then remove the `workiq`, `work-tools`, and `work-scan` services and the agent's `work-tools` entry in `uses` from `azure.yaml`:

```powershell
$env:AZURE_DEV_USER_AGENT = 'microsoft_foundry_skill'
azd ai routine delete work-scan --force
azd ai toolbox delete work-tools
azd ai connection delete workiq
```

Delete the Entra app registration or its client secret.

## Next step

[Step 10](10-improve-responses-with-evals.md) measures response quality with Foundry evaluations. Steps 11 to 17 then make the agent always on; [Make the agent always on](always-on-overview.md) explains why and in what order.
