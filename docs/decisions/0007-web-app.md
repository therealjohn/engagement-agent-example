# 0007: Web app architecture

**Status:** Verified (2026-12-11). The React client, Fastify API, Container Apps infrastructure, and Entra sign-in are implemented and deployed.

## Question

How should a person inspect and correct the engagement ledger, and chat with the agent, without exposing Azure credentials to browser code?

## Requirements

| Requirement | Reason |
|---|---|
| Read and edit the same records as the agent | A correction made in the UI must be visible to the agent on its next run, and vice versa. |
| Keep Azure credentials out of the browser | Storage and Foundry access belong to a trusted server component. |
| Provision and deploy with azd | The sample should have one reproducible path from code to Azure. |
| Support a personal deployment | Each person owns their app and data; this version is not a shared multi-user CRM. |
| Provide both an operational UI and agent chat | People need a direct way to inspect records as well as a conversational way to work with them. |

## Decision

Build a React and TypeScript single-page application with a Fastify and TypeScript backend-for-frontend (BFF). Serve both from one Azure Container App. The API reads and writes the same Azure Table and Blob Storage account as the hosted agent, and it calls the agent through the Foundry project endpoint.

The browser calls same-origin `/api/*` routes. The API validates requests, owns the Azure SDK clients, and streams responses from Foundry. In Azure, the API uses a user-assigned managed identity for Table Storage, Blob Storage, and Foundry access. Container Apps built-in authentication signs users in through Microsoft Entra ID and restricts access to the object ID of the person who provisions the deployment.

Each user deploys an independent copy. The app does not add per-record ownership or multi-user data partitioning.

## Options considered

| Option | Decision |
|---|---|
| React SPA calls Azure Storage and Foundry directly | Rejected. Browser code cannot safely hold service credentials, and it would expose storage operations outside the API's validation boundary. |
| Static SPA plus a separate API service | Rejected for this sample. It adds another deployable service and cross-origin configuration without a requirement to scale or release them independently. |
| React SPA and API in one Container App | Chosen. One origin and one deployment, while the API still keeps privileged operations off the client. |
| Separate CRM database | Rejected. It would create two authoritative copies of customer and engagement state. The existing Azure Tables and Blob Storage are sufficient for this sample's one-owner workload. |
| Multi-user app with row-level ownership | Deferred. It requires a partitioning and authorization design across both agent and web access, beyond adding more allowed sign-in identities. |

## Identity and data flow

- Container Apps built-in authentication performs Entra sign-in before a request reaches the app.
- The API reads the authenticated principal from the platform-provided `x-ms-client-principal` header. The API must only be exposed behind this authentication layer in Azure.
- A user-assigned managed identity gives the API access to the shared storage account and Foundry. The app registration uses a federated identity credential, so there is no client secret.
- Local development uses `DefaultAzureCredential` with the developer's Azure CLI sign-in. The local Vite server proxies API calls to Fastify.
- Agent and web data share the engagement Tables and Blobs. Web chat threads are stored separately from Teams conversations.

## Consequences

- The API has broad access to the deployment's shared data. The Entra allowed-principal policy restricts who can reach the app, but it does not provide per-user data isolation. Each person should deploy their own instance.
- The web app and agent share the storage schema. Schema changes must remain compatible with both clients, and writes should preserve properties owned by the other client.
- The API can change independently of the React UI, but both are built and deployed together in one container image.
- Local development requires Azure permissions and reaches the hosted environment's data. Use synthetic data until you have reviewed the [private data boundary](../private-data.md).
- Deleting the storage account removes both the web app's and agent's ledger data. It is not a web-only cleanup action.

## Sources

- [Azure Developer CLI: `azure.yaml` reference](https://learn.microsoft.com/azure/developer/azure-developer-cli/azd-schema)
- [Azure Container Apps authentication](https://learn.microsoft.com/azure/container-apps/authentication)
- [Managed identities for Azure Container Apps](https://learn.microsoft.com/azure/container-apps/managed-identity)
- [Manage hosted-agent sessions](https://learn.microsoft.com/azure/ai-foundry/agents/how-to/manage-hosted-sessions)
