# Configuration

**Status:** Defined in stages 1 to 7. Stages 1 to 4 configure local agent runs. Stage 5 adds hosted storage, stage 6 adds memory, and stage 7 adds the web app.

## Private data folder

`ENGAGEMENT_DATA_ROOT` points to a folder outside the repository for customer inputs, local engagement state, and generated output. Set it in your shell for file commands as described in [stage 1](../build/01-set-up-workspace.md#step-2-create-your-private-data-folder). After scaffolding, save the same path in the selected `azd` environment with `azd env set`, as described in [stage 2](../build/02-run-daily-review.md#step-1-scaffold-the-agent-project). If the variable is missing at runtime, the agent stops with an error rather than falling back to a folder inside the repository.

```text
<ENGAGEMENT_DATA_ROOT>/
  inputs/          Real exports: accounts, priorities, telemetry, contacts
  state/           engagement.sqlite3 (stage 4: accepted follow-ups)
  output/          Generated review plans and drafts
```

The agent reads `inputs/`, reads and writes `state/`, and writes `output/`. It never writes into the repository. Stage 4 keeps accounts, signals, and source commitments in `inputs/`; only follow-ups explicitly accepted by the user go into SQLite.

To use the public synthetic data, copy `samples/data/*.json` (`accounts.json`, `signals.json`, `commitments.json`) into `inputs/`, as described in [stage 2](../build/02-run-daily-review.md). The agent never reads `samples/data/` directly, so a test run can't leave files in your clone. You can also start with an empty `inputs/` folder and ask the agent to add customers; its tools write validated JSON in the same format. Stage 2 doesn't use `state/` yet.

[Stage 3](../build/03-use-private-data.md) shows how to select a separate data folder for a private pilot, populate it in Agent Inspector or from local CSV exports, and switch back to the synthetic sample.

## Foundry settings

Stage 2 uses [`azd ai agent init`](https://learn.microsoft.com/azure/foundry/agents/how-to/init-agent-project) to scaffold the sample and connect it to your Foundry project and model deployment. The generated `azure.yaml` describes the agent and its model configuration; `azd` keeps environment-specific values under `.azure/`. That directory is ignored by Git. Don't copy those values into a settings file under `ENGAGEMENT_DATA_ROOT` or store customer data in `.azure/`.

[`azd ai agent run`](https://learn.microsoft.com/azure/foundry/agents/how-to/run-hosted-agent-locally) supplies the selected environment's values to the local agent. Authentication uses your Entra ID sign-in locally and the agent identity when hosted ([0003](../decisions/0003-model-access.md)). No model API key is needed.

## Hosted settings

[Stage 5](../build/05-deploy-to-foundry.md) deploys from a separate azd environment, `hosted`, which copies the Foundry values from your local environment. The hosted agent keeps its data in an Azure storage account that `azd provision` creates ([0002](../decisions/0002-engagement-state-store.md)). A hosted agent receives only the variables in the `env` map of its service in `azure.yaml`; azd fills each `${...}` value from the selected environment.

| Variable | Set by | Local (`src-dev`) | Hosted (`hosted`) |
|---|---|---|---|
| `ENGAGEMENT_STORAGE` | `azd env set` | Not set (local files) | `azure` |
| `ENGAGEMENT_DATA_ROOT` | `azd env set` | Your private folder outside the repository | Not used |
| `ENGAGEMENT_TABLE_ENDPOINT` | `azd provision` output `engagementTableEndpoint` | Not set | `https://<account>.table.core.windows.net/` |
| `ENGAGEMENT_BLOB_ENDPOINT` | `azd provision` output `engagementBlobEndpoint` | Not set | `https://<account>.blob.core.windows.net/` |
| `ENGAGEMENT_SEED_DIR` | `azd env set` | Not set | `seed`, the synthetic sample copied into the agent's service folder |

`azd provision` also writes `engagementStorageAccount` and `engagementStorageAccountId` to the azd environment. The agent doesn't read them; the `postdeploy` hook and the Azure CLI commands in stage 5 use them. The Bicep outputs use camelCase names because Azure Resource Manager changes the casing of upper-case output names; `azure.yaml` maps the endpoints to the `ENGAGEMENT_*` variables the agent reads.

When `ENGAGEMENT_SEED_DIR` is set, the current agent seeds missing rows and fields before reading the ledger, without replacing existing values. A relative seed path is resolved against the agent's service folder. The `meta` table records the seed version so subsequent sessions do not repeat the same seed.

## Memory settings

[Stage 6](../build/06-add-memory.md) configures Foundry memory behind one setting, `ENGAGEMENT_MEMORY` ([0006](../decisions/0006-agent-memory.md)). [Use another memory service](../build/other-memory-services.md) describes the optional Empirical switch. An unknown value stops the agent with an error. The runtime default remains `none`; the guide explicitly selects `foundry`, and existing deployments are not switched automatically.

| Variable | Used when | Value |
|---|---|---|
| `ENGAGEMENT_MEMORY` | Always | `none` (runtime default), `foundry` (stage 6), or `empirical` (optional guide) |
| `ENGAGEMENT_AGENT_NAME` | Any backend | Name in the `agent:` provenance tag; defaults to `engagement-review` |
| `EMPIRICAL_API_KEY` | `empirical` | Hosted: from the `empirical` project connection, which `azd deploy` creates from the `hosted` environment. Local: set in your shell only |
| `EMPIRICAL_WORKSPACE_ID` | `empirical` | Workspace id from `empirical workspace create`, set with `azd env set` |
| `EMPIRICAL_BASE_URL` | `empirical` | Optional; defaults to the Empirical service |
| `ENGAGEMENT_MEMORY_EMBEDDING_MODEL` | `foundry` | Name of an embedding model deployment in the Foundry project |
| `ENGAGEMENT_MEMORY_STORE` | `foundry` | Optional; defaults to `engagement-memory` |
| `ENGAGEMENT_MEMORY_SCOPE` | `foundry` | Optional; defaults to `owner` |

The Foundry backend also reads `FOUNDRY_PROJECT_ENDPOINT` and `AZURE_AI_MODEL_DEPLOYMENT_NAME`, which azd already supplies. Its store is created on first use and is not changed automatically when model settings change. All optional runtime overrides must be mapped into the agent service's `env`, as well as set in azd.

The full sample's current `azure.yaml` retains the Empirical connection from the tested deployment. Stage 6 explains how to remove that unused dependency for a Foundry-only build. The optional guide adds it back when switching. Keep `EMPIRICAL_API_KEY` out of the `src-dev` azd environment; the hosted agent reads it through the connection, while local Empirical runs use a temporary shell value.

## Web app settings

Stage 7's API reads its configuration from `src/web/api/.env` during local development. From `src/web`, run `npm run env -- hosted` to copy only the needed endpoint and agent-name values from the selected azd environment. The generated file is ignored by Git and contains no credentials.

| API variable | Local source | Azure source |
|---|---|---|
| `ENGAGEMENT_TABLE_ENDPOINT` | `engagementTableEndpoint` from azd | Injected by `infra/modules/web.bicep` |
| `ENGAGEMENT_BLOB_ENDPOINT` | `engagementBlobEndpoint` from azd | Injected by `infra/modules/web.bicep` |
| `FOUNDRY_PROJECT_ENDPOINT` | Foundry project endpoint from azd | Injected by `infra/modules/web.bicep` |
| `AGENT_NAME` | `AGENT_AGENT_FRAMEWORK_AGENT_BASIC_RESPONSES_NAME` | `agentName` Bicep parameter |
| `AZURE_CLIENT_ID` | Not set; `DefaultAzureCredential` uses developer sign-in | Web app's user-assigned managed identity client ID |
| `PORT` | Optional; defaults to `3000` | Set to `3000` by Bicep |

The web container's Azure settings come from Bicep. Its managed identity receives data roles on the engagement storage account and Azure AI User on the Foundry account. Entra authentication is enforced by Container Apps built-in auth, restricted to the provisioning user's object ID. See [stage 7](../build/07-add-web-app.md) and [decision 0007](../decisions/0007-web-app.md).

## Teams and routine settings

Stage 8 stores the personal Teams conversation reference and recent text history in the `teams` Azure Table when hosted. Local runs use `teams.json` under `ENGAGEMENT_DATA_ROOT`. The table is part of the shared engagement storage account; no Teams-specific credential or `azd env` value is required.

The `daily-review` routine is declared in `azure.yaml` and deployed with `azd deploy daily-review`. Its schedule is expressed as a five-field cron expression and an IANA `timeZone` value. The current routines extension does not expand environment variables in the trigger, so set the timezone as a literal in the service definition. See [stage 8](../build/08-add-teams.md).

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

Scan state, handled source keys, and email drafts are stored in the `workcontext` Azure Table, or `workcontext.json` under `ENGAGEMENT_DATA_ROOT` locally. See [stage 9](../build/09-add-work-context.md).