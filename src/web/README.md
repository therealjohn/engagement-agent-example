# Engagement web app

A web frontend for the engagement agent. It reads and writes the same Azure Tables and Blobs as the hosted agent in `src/agent-framework-agent-basic-responses`, and it chats with that agent through the Foundry project.

- `api/`: Fastify 5 + TypeScript. Serves `/api/*` and, in production, the built SPA from `client/dist`.
- `client/`: Vite + React 19 + React Router 7.

## Run locally

You need Node 22 and a deployed `hosted` azd environment (Stage 5 or later).

```powershell
cd src/web
npm install
az login              # or: azd auth login
npm run env           # writes api/.env from `azd env get-values -e hosted`
npm run dev           # API on :3000, client on http://localhost:5173
```

`npm run env` copies only the four variables below into `api/.env`. Pass a different azd environment with `npm run env -- <name>`. The file is git-ignored; don't commit it.

Your signed-in identity needs data access to the storage account (Storage Table Data Contributor and Storage Blob Data Contributor) and permission to call the agent (Azure AI User on the Foundry project). Without the storage roles, API calls fail with `403 AuthorizationPermissionMismatch`.

Other scripts:

| Script | What it does |
| --- | --- |
| `npm run build` | Builds the client, then the API |
| `npm start` | Runs `node api/dist/server.js` (serves the API and the built client on `PORT`) |
| `npm test` | Runs the API tests with Vitest |
| `npm run typecheck` | Runs `tsc --noEmit` in both workspaces |

## Environment variables

| Name | Required | Example |
| --- | --- | --- |
| `ENGAGEMENT_TABLE_ENDPOINT` | Yes | `https://<account>.table.core.windows.net/` |
| `ENGAGEMENT_BLOB_ENDPOINT` | Yes | `https://<account>.blob.core.windows.net/` |
| `FOUNDRY_PROJECT_ENDPOINT` | For chat | `https://<resource>.services.ai.azure.com/api/projects/<project>` |
| `AGENT_NAME` | For chat | `persistent-agent-example` |
| `AZURE_CLIENT_ID` | In Azure | Client ID of the user-assigned managed identity |
| `PORT` | No | `3000` (default) |

The API authenticates with `DefaultAzureCredential`. Locally that's your Azure CLI or azd sign-in; in Azure Container Apps it's the managed identity named by `AZURE_CLIENT_ID`.

## Sign-in

In Azure, Container Apps built-in authentication (Microsoft Entra ID) sits in front of the app and forwards the user in the `x-ms-client-principal` header. The API reads the user's name and object ID from it (`GET /api/me`), and chat threads are stored per user. Locally there's no header, so everyone is "Local developer". The sidebar's sign-out link (`/.auth/logout`) only works in Azure.

## Container image

```powershell
docker build -t engagement-web src/web
docker run -p 3000:3000 --env-file src/web/api/.env engagement-web
```

Inside a container, `DefaultAzureCredential` can't use your local CLI sign-in, so a local `docker run` only works with service principal variables (`AZURE_TENANT_ID`, `AZURE_CLIENT_ID`, `AZURE_CLIENT_SECRET`). In Container Apps it uses the managed identity.
