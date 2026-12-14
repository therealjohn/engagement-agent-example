# 7. Add the web app

Chat is useful for asking about one customer, but it's hard to scan all open work that way. Add a web app with customer records, blockers, follow-ups, and agent chat. The app and agent share Azure Tables and Blob Storage, so a note saved in either place appears on the same customer timeline.

The app is a React and TypeScript single-page application with a Fastify API in the same Node.js project. One Azure Container App serves both the API and the built client. The API uses a managed identity for Azure access; the browser never receives storage or Foundry credentials.

Use the hosted agent and storage from [step 5](05-deploy-to-foundry.md) and the memory setup from [step 6](06-add-memory.md).

## What the app does

- Shows customers and their engagement state, including labels, health signals, blockers, stakeholders, and follow-ups.
- Lets you create and edit customer details, notes and updates, contacts, blockers, labels, and follow-up steps and notes.
- Provides an attention view for open work.
- Supports customer logos and attachments in Azure Blob Storage.
- Starts and resumes agent conversations, streaming the response and tool activity into the chat.
- Reads and writes the same engagement records as the agent.

The web app is for one owner per deployment, matching the sample's data model. Review [where pilot data goes](../private-data.md) before connecting real customer records.

## A look at the app

These local-preview screenshots use fictional customer records. The chat response is a canned example, not a live Foundry response.

![Alpine Signal customer detail showing its plan, open blocker, and contacts.](../assets/images/engagement-customer-detail.png)

![Agent chat explaining why Alpine Signal needs attention.](../assets/images/engagement-agent-chat.png)

## Architecture

```mermaid
flowchart LR
    U[You in browser] -->|Entra sign-in| E[Container Apps built-in auth]
    E --> W[One Container App<br>React SPA + Fastify API]
    W -->|managed identity| T[(Azure Tables<br>shared engagement data)]
    W -->|managed identity| B[(Azure Blob Storage<br>plans, logos, attachments)]
    W -->|managed identity| A[Foundry hosted agent]
    A[Foundry hosted agent] -->|agent identity| T
    A -->|agent identity| B
```

The API validates requests, owns the Azure SDK clients, and serves the production React build from the same origin. Each web thread maps to a Foundry conversation. The API calls the named agent over the Responses protocol and forwards text and tool events as server-sent events. Container Apps built-in authentication signs the user in with Microsoft Entra ID and permits only the object ID configured during provisioning.

## Before you start

- Complete steps 5 and 6 and select the `hosted` azd environment.
- Node.js 22 or later and npm are installed.
- You are signed in with both `azd auth login` and `az login`.
- Your identity has access to the hosted storage account and Foundry project. Step 5 grants storage data roles to the person who provisions; local chat also requires permission to use the Foundry project.
- To provision the web infrastructure, you can create role assignments on the project resource group and create an application registration in your Entra tenant. The exact permissions depend on your organization's policy.
- Run commands from the repository root unless a step says otherwise.

## Step 1: Inspect the web project

Use `src/web` in the completed sample as a reference for adding the React client and Fastify API to your build workspace. Connect the customer, review, and chat features first; the approval, background-work, and usage panels depend on services added in later chapters.

```text
src/web/
  api/       Fastify API, Azure clients, request validation, and API tests
  client/    React pages, components, and styles
  Dockerfile Builds both workspaces into one production image
```

The npm root uses workspaces. The API owns all storage and Foundry access; the client calls `/api/*` and does not connect directly to Azure services.

Install the locked dependencies and run the project's checks:

```powershell
cd src/web
npm ci
npm run typecheck
npm test
npm run build
```

## Step 2: Configure local development

The local API reads the endpoints and agent name from `api/.env`. This connects to the hosted ledger, not the private data folder from step 3. Use a deployment with synthetic data: edits made on `localhost` also change the deployed app's records. From `src/web`, generate the ignored settings file:

```powershell
npm run env -- hosted
```

The command copies only the values the API needs. It does not copy credentials. The file is local and git-ignored; do not commit it.

| API setting | Source | Used for |
|---|---|---|
| `ENGAGEMENT_TABLE_ENDPOINT` | `engagementTableEndpoint` from `azd provision` | Shared customer and engagement records |
| `ENGAGEMENT_BLOB_ENDPOINT` | `engagementBlobEndpoint` from `azd provision` | Review plans, logos, and attachments |
| `FOUNDRY_PROJECT_ENDPOINT` | Hosted Foundry project endpoint | Agent chat |
| `AGENT_NAME` | `AGENT_AGENT_FRAMEWORK_AGENT_BASIC_RESPONSES_NAME` | Selects the hosted agent |
| `AZURE_CLIENT_ID` | Set by Container Apps in Azure | Selects the web app's user-assigned managed identity |
| `PORT` | Optional; defaults to `3000` | API listener |

Locally, `DefaultAzureCredential` uses your Azure CLI sign-in. In Azure, it uses the web app's managed identity. That identity is not available to the local process.

Start the API and Vite development server:

```powershell
npm run dev
```

Open `http://localhost:5173`. Vite serves the client and proxies `/api` requests to the API on port 3000. Local development does not use Container Apps sign-in; treat a local instance as a trusted developer tool.

Useful commands from `src/web`:

| Command | Purpose |
|---|---|
| `npm run dev` | Run the API and client with live reload |
| `npm run env -- hosted` | Write local API settings from an azd environment |
| `npm run typecheck` | Type-check both workspaces |
| `npm test` | Run API tests |
| `npm run build` | Build the React client and API |

Stop the development servers with `Ctrl+C`, then run `cd ..\..` to return to the repository root.

## Step 3: Connect the web app to azd

The `web` service in the repository's `azure.yaml` points azd at the source and Dockerfile:

```yaml
services:
  web:
    project: src/web
    host: containerapp
    language: ts
    docker:
      path: Dockerfile
      registry: ${webRegistryEndpoint}
      remoteBuild: true
```

The per-service `registry` matters: the Foundry agent service keeps its own build configuration. This Container App uses its own Azure Container Registry, so do not set a project-wide registry that changes the agent's deployment behavior.

The `web` module in `infra/modules/web.bicep` provisions:

- An Azure Container Registry, Log Analytics workspace, and Container Apps environment.
- A user-assigned managed identity with access to the engagement storage account and Foundry account.
- The Container App, which serves the API and SPA on port 3000.
- Entra built-in authentication and an app registration. A federated identity credential lets the managed identity sign in; there is no client secret.

`infra/main.bicep` connects this module to the existing Foundry project and the storage account from step 5. Bicep passes the endpoints, agent name, and identity configuration directly to the app. If you renamed the agent service's `name` in `azure.yaml`, also update the `agentName` parameter in `infra/main.bicep` to match.

The shared storage module adds the CRM and thread tables plus containers for logos and attachments. In the agent, `engagement/azure_storage.py` seeds missing records and fields without replacing existing values; Azure Table merge writes preserve fields added by either client. `crm_tools.py` exposes customer records to the agent. Chat history and long-term memory are separate from this ledger.

The app is restricted to the object ID of the person running `azd provision`. To let another person use the sample, they should deploy their own copy. Simply adding another sign-in identity does not partition or isolate the shared data.

## Step 4: Provision Azure resources

From the repository root, confirm the selected environment:

```powershell
azd env list
azd env select hosted
```

Provision the infrastructure:

```powershell
$env:AZURE_DEV_USER_AGENT = 'microsoft_foundry_skill'
azd provision --no-prompt
```

The web module creates its resources in the resource group that contains the Foundry project. Provisioning also creates the engagement tables and containers declared in `infra/modules/engagement-storage.bicep`. Existing records are retained when the storage account already exists.

Check the outputs:

```powershell
azd env get-value webUri
azd env get-value webRegistryEndpoint
azd env get-value engagementTableEndpoint
azd env get-value engagementBlobEndpoint
```

These are infrastructure outputs, not secrets. The web container receives its runtime settings from Bicep. No separate `azd env set` is required for the web service in this sample.

## Step 5: Build and deploy the web app

If your deployed agent is still running the step 5 or 6 code, deploy the updated agent first so chat can use the shared CRM tools. Deploy `web` separately so this step does not create the Step 8 routine:

```powershell
$env:AZURE_DEV_USER_AGENT = 'microsoft_foundry_skill'
# Skip the first deploy if your hosted agent already has the CRM tools.
azd deploy agent-framework-agent-basic-responses --no-prompt
azd deploy web --no-prompt
```

azd builds the web image remotely, pushes it to the web registry, and updates the Container App. The service uses the provisioned managed identity to access Tables, Blobs, and Foundry. If you are using the full sample, the agent deployment can also generate a Teams package. Leave it uninstalled until step 8.

Read the deployed URL and open it:

```powershell
azd env get-value webUri
```

Sign in with the Entra account that provisioned the app. An unauthenticated browser cannot use the app, and a different user should be denied by the allowed-principal policy.

## Step 6: Check your work

Use synthetic data. If the hosted ledger is empty, ask the agent to list the accounts. The first ledger read loads the sample records when `ENGAGEMENT_SEED_DIR` is set to `seed`.

1. Open **Customers** and confirm the seeded accounts appear. In **Overview**, confirm **Attention** lists accounts with open work.
2. Open a customer and add a note. Confirm it appears in the activity timeline.
3. Add or update a follow-up, including an owner and a step. Confirm the change appears in the follow-up list and attention view.
4. Open agent chat and ask "What notes and open follow-ups does Adventure Works have?" Confirm the response includes the record you added in the app.
5. Ask "Add a note to Adventure Works that we agreed to review the rollout checklist on Friday." Open the customer's activity again and confirm the new note appears alongside the one created through the web app.
6. Ask "Run today's engagement review and save the plan." Open **Reviews** and confirm the saved plan is available.

The agent and web app share records, but chat threads are web-app state. Teams conversations remain separate when you add Step 8.

Run the local checks again after making changes:

```powershell
cd src/web
npm run typecheck
npm test
npm run build
```

## Troubleshooting

| Symptom | Check |
|---|---|
| API returns `403 AuthorizationPermissionMismatch` | Your local Azure CLI identity needs the storage data roles. In Azure, verify the web managed identity has Table and Blob Data Contributor. |
| Agent chat reports a Foundry authorization error | Confirm `FOUNDRY_PROJECT_ENDPOINT` and `AGENT_NAME`; your local identity needs Foundry access, and the web identity needs Azure AI User on the Foundry account. |
| Local API cannot find its configuration | Rerun `npm run env -- hosted` from `src/web` after selecting the correct azd environment. |
| Sign-in works but the app denies access | The built-in auth policy allows only the provisioning user's object ID. Review the allowed identity in `infra/modules/web.bicep`. |
| The site opens but page refresh returns 404 | The production API must serve the built client with its SPA fallback. Rebuild and deploy the `web` service. |
| The remote image build fails or the app cannot pull the image | Check `webRegistryEndpoint` and the registry permissions of the deploying identity for build failures. For image pull failures, check the Container App identity's `AcrPull` assignment. |

## Costs and cleanup

The web deployment adds an Azure Container Registry, Log Analytics workspace, Container Apps environment, Container App, Entra app registration, and managed identity. Azure Container Apps can scale to zero; the registry, logs, storage, and other resources can still incur charges. Check current prices for your region and usage before deploying.

For web-only cleanup, review the resources in `infra/modules/web.bicep` and `infra/modules/web-app-registration.bicep`. Keep the shared storage account and Foundry project: deleting the account would also delete the agent's engagement data and review plans. Don't use `azd down` as a web-only cleanup command.

## Next step

[Add the Teams bot and daily routine](08-add-teams.md) to receive a review without opening the web app.
