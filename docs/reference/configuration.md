# Configuration

Choose your run mode first. A local run uses a private data folder and your Microsoft Entra sign-in. A hosted run uses Azure Storage and the agent's own identity. Keep the two `azd` environments separate so local fixtures don't become hosted data.

## Private data folder

Set `ENGAGEMENT_DATA_ROOT` to a folder outside the repository. Set it [in your shell](../build/01-set-up-workspace.md#step-2-create-your-private-data-folder) for file commands and [in your local `azd` environment](../build/02-run-daily-review.md#step-1-scaffold-the-agent-project) for the agent. The local agent rejects a missing path or one inside the checkout.

```text
<ENGAGEMENT_DATA_ROOT>/
  inputs/          Real exports: accounts, priorities, telemetry, contacts
  state/           engagement.sqlite3 (follow-ups, run records, and pending approvals)
  output/          Generated review plans and drafts
```

Copy the JSON fixtures from `samples/data/` into `inputs/` before running the sample. The local agent works with the copies, not the checked-in fixtures. To test approved records, [create a separate pilot folder](../build/03-use-private-data.md).

## Foundry settings

Step 2 uses [`azd ai agent init`](https://learn.microsoft.com/azure/foundry/agents/how-to/init-agent-project) to scaffold the sample and connect it to your Foundry project and model deployment. The generated `azure.yaml` describes the agent and its model configuration; `azd` keeps environment-specific values under `.azure/`. That directory is ignored by Git. Don't copy those values into a settings file under `ENGAGEMENT_DATA_ROOT` or store customer data in `.azure/`.

[`azd ai agent run`](https://learn.microsoft.com/azure/foundry/agents/how-to/run-hosted-agent-locally) supplies the selected environment's values to the local agent. Authentication uses your Entra ID sign-in locally and the agent identity when hosted ([0003](../decisions/0003-model-access.md)). No model API key is needed.

## Hosted settings

[Deploy from a separate `hosted` environment](../build/05-deploy-to-foundry.md). `azd provision` creates the Azure storage account. Map custom runtime settings in the service's `env` block in `azure.yaml`; `azd` resolves `${...}` values from the selected environment. Foundry also injects platform settings such as the project endpoint.

| Variable | Set by | Local (`src-dev`) | Hosted (`hosted`) |
|---|---|---|---|
| `ENGAGEMENT_STORAGE` | `azd env set` | Not set (local files) | `azure` |
| `ENGAGEMENT_DATA_ROOT` | `azd env set` | Your private folder outside the repository | Not used |
| `ENGAGEMENT_TABLE_ENDPOINT` | `azd provision` output `engagementTableEndpoint` | Not set | `https://<account>.table.core.windows.net/` |
| `ENGAGEMENT_BLOB_ENDPOINT` | `azd provision` output `engagementBlobEndpoint` | Not set | `https://<account>.blob.core.windows.net/` |
| `ENGAGEMENT_QUEUE_ENDPOINT` | `azd provision` output `engagementQueueEndpoint` | Not set | Step 13 queue endpoint; enables the host's inbox lease and timer tools |
| `ENGAGEMENT_SEED_DIR` | `azd env set` | Not set | `seed`, the synthetic sample copied into the agent's service folder |

`azd provision` also writes `engagementStorageAccount` and `engagementStorageAccountId`. Use them for Azure CLI storage checks and for the postdeploy hook that grants the agent's storage roles.

When `ENGAGEMENT_SEED_DIR` is set, the agent seeds missing rows and fields before reading the ledger, without replacing existing values. A relative seed path is resolved against the agent's service folder. The `meta` table records the seed version so subsequent sessions do not repeat the same seed.

## Memory settings

Set `ENGAGEMENT_MEMORY` to enable [Foundry memory](../build/06-add-memory.md) or [connect an external provider](../build/other-memory-services.md). An unknown value stops startup. Switching backends doesn't migrate memories or change engagement records.

| Variable | Used when | Value |
|---|---|---|
| `ENGAGEMENT_MEMORY` | Always | `none` (runtime default), `foundry` (step 6), or `empirical` (optional guide) |
| `ENGAGEMENT_AGENT_NAME` | Any backend | Name in the `agent:` provenance tag; defaults to `engagement-review` |
| `EMPIRICAL_API_KEY` | `empirical` | Hosted: from the `empirical` project connection, which `azd deploy` creates from the `hosted` environment. Local: set in your shell only |
| `EMPIRICAL_WORKSPACE_ID` | `empirical` | Workspace id from `empirical workspace create`, set with `azd env set` |
| `EMPIRICAL_BASE_URL` | `empirical` | Optional; defaults to the Empirical service |
| `ENGAGEMENT_MEMORY_EMBEDDING_MODEL` | `foundry` | Name of an embedding model deployment in the Foundry project |
| `ENGAGEMENT_MEMORY_STORE` | `foundry` | Optional; defaults to `engagement-memory` |
| `ENGAGEMENT_MEMORY_SCOPE` | `foundry` | Optional; defaults to `owner` |

The Foundry backend also reads `FOUNDRY_PROJECT_ENDPOINT` and `AZURE_AI_MODEL_DEPLOYMENT_NAME`, which azd already supplies. Its store is created on first use and is not changed automatically when model settings change. All optional runtime overrides must be mapped into the agent service's `env`, as well as set in azd.

If you don't use Empirical, remove the connection, its entry in the agent service's `uses`, and its environment mappings as described in [Add Foundry memory](../build/06-add-memory.md). Keep `EMPIRICAL_API_KEY` out of `src-dev`; use a temporary shell value for local Empirical runs.

## Web app settings

Step 7's API reads its configuration from `src/web/api/.env` during local development. From `src/web`, run `npm run env -- hosted` to copy only the needed endpoint and agent-name values from the selected azd environment. The generated file is ignored by Git and contains no credentials.

| API variable | Local source | Azure source |
|---|---|---|
| `ENGAGEMENT_TABLE_ENDPOINT` | `engagementTableEndpoint` from azd | Injected by `infra/modules/web.bicep` |
| `ENGAGEMENT_BLOB_ENDPOINT` | `engagementBlobEndpoint` from azd | Injected by `infra/modules/web.bicep` |
| `ENGAGEMENT_QUEUE_ENDPOINT` | `engagementQueueEndpoint` from azd | Injected by `infra/modules/web.bicep`; used for best-effort worker wakes |
| `FOUNDRY_PROJECT_ENDPOINT` | Foundry project endpoint from azd | Injected by `infra/modules/web.bicep` |
| `AGENT_NAME` | `AGENT_AGENT_FRAMEWORK_AGENT_BASIC_RESPONSES_NAME` | `agentName` Bicep parameter |
| `AZURE_CLIENT_ID` | Not set; `DefaultAzureCredential` uses developer sign-in | Web app's user-assigned managed identity client ID |
| `PORT` | Optional; defaults to `3000` | Set to `3000` by Bicep |

The web container's Azure settings come from Bicep. Its managed identity receives data roles on the engagement storage account and Azure AI User on the Foundry account. Entra authentication is enforced by Container Apps built-in auth, restricted to the provisioning user's object ID. See [step 7](../build/07-add-web-app.md) and [decision 0007](../decisions/0007-web-app.md).

## Teams settings

Step 8 stores the personal Teams conversation reference and recent text history in the `teams` Azure Table when hosted. Local runs use `teams.json` under `ENGAGEMENT_DATA_ROOT`. The table is part of the shared engagement storage account; no Teams-specific credential or `azd env` value is required.

The `daily-review` routine from [step 8](../build/08-add-teams.md) is no longer declared in `azure.yaml`. Follow [step 13](../build/13-add-an-event-inbox-and-timers.md#deploy-and-test-in-azure) to retire any deployed copy and enable the replacement timer.

## Work context settings

The `workiq` connection, `work-tools` toolbox, and `work-scan` routine are declared in `azure.yaml` and deploy with `azd up`. The connection needs the Entra app values below; if they're unset, the `workiq` deploy fails.

| Variable | Set by | Purpose |
|---|---|---|
| `AZURE_TENANT_ID` | azd | Entra tenant for the OAuth authorize, token, and refresh URLs |
| `WORKIQ_CLIENT_ID` | `azd env set` | Entra app registration with the delegated `WorkIQAgent.Ask` permission |
| `WORKIQ_CLIENT_SECRET` | `azd env set` | Client secret for that app; stored only in the azd environment and the Foundry connection |
| `TOOLBOX_WORK_TOOLS_MCP_ENDPOINT` | `azd deploy work-tools` | Toolbox MCP endpoint; managed by azd |
| `WORKIQ_TOOLBOX_ENDPOINT` | Agent env in `azure.yaml` | Copy of the toolbox endpoint inside the container; Work IQ tools load only when it has a value |
| `WORK_SCAN_MAX_FOLLOW_UPS` | `azd env set` | Maximum follow-ups one scan can create; defaults to 5 |

The agent stores work context and email drafts in `workcontext`. Durable scan progress is in `scans`, handled source keys are in `processed`, and scan inputs and extracted items are in the `workscans` blob container. The local paths are `workcontext.json` and `workscans/` under `ENGAGEMENT_DATA_ROOT`. Run [Work IQ scans](../build/14-make-the-work-scan-durable.md) interactively with delegated consent; the worker's managed identity doesn't inherit it.

## Run limits

Set these in the agent service `env` block in `azure.yaml` for hosted runs, or in your shell locally. See [step 11](../build/11-record-every-run.md).

| Variable | Default | Purpose |
|---|---|---|
| `RUN_MAX_TOOL_CALLS` | `40` | Tool calls allowed in one run before the agent is told to stop |
| `RUN_MAX_SECONDS` | `300` | Model run time limit. For step 13, set it for both the agent and worker through azd; the worker accepts 1 through 360 seconds. The owner lease adds 60 seconds to the run limit. |

Run records and claimed side effects are stored in the `runs` and `effects` Azure Tables, or in `ENGAGEMENT_DATA_ROOT/state/engagement.sqlite3` locally.

## Delete approval settings

`APPROVAL_TTL_HOURS` sets how long a new delete request remains actionable. It defaults to `24` and accepts positive fractional values for testing. Set it in your local shell or use `azd env set APPROVAL_TTL_HOURS <hours> -e <environment>` and redeploy the agent. Existing requests keep their original deadline.

The agent and web app share the `pendingactions` Azure table. Local agent runs use the `pending_actions` table in `ENGAGEMENT_DATA_ROOT/state/engagement.sqlite3`. Run `azd provision` before deploying this step to an existing environment to create the new table. See [step 12](../build/12-require-approval-for-irreversible-actions.md).

## Inbox and timer settings

[Step 13](../build/13-add-an-event-inbox-and-timers.md) provisions the `inbox`, `timers`, `lease`, and `agentstate` tables and the `wake` Storage Queue. Bicep configures the Functions worker's managed identity, its queue trigger connection, the engagement table endpoint, and the Foundry project endpoint and agent name.

| Variable | Default | Purpose |
|---|---|---|
| `DAILY_REVIEW_CRON` | `0 8 * * 1-5` | Five-field cron expression for seeding the daily review timer |
| `DAILY_REVIEW_TIME_ZONE` | `America/New_York` | IANA time zone for that schedule |
| `DAILY_REVIEW_ENABLED` | `false` | Initial state for the timer. Leave it disabled during migration. |
| `ENGAGEMENT_TIME_ZONE` | `America/New_York` | Agent's time zone for natural-language check dates |

The worker seeds the daily timer only if its row doesn't exist, so redeploying doesn't change an existing schedule or its enabled state. Enable it from **Overview** > **Agent background work** after checking that the old routine has stopped.

## Proactive delivery settings

| Variable | Default | Purpose |
|---|---|---|
| `QUIET_HOURS` | `20:00-07:30` | Local time window when proactive messages from scheduled reviews and customer checks wait in the outbox |
| `QUIET_HOURS_TIME_ZONE` | `UTC` | IANA time zone for `QUIET_HOURS` |

Map both settings in the [agent service's `env` block](../build/16-deliver-through-an-outbox.md#configure-quiet-hours) to override the defaults in Azure. Once quiet hours end, due rows wait for the next agent run to dispatch them.