# Use another memory service

**Status:** Empirical is implemented and was tested locally and on the hosted agent. This is an optional extension to [stage 6](06-add-memory.md), not another numbered stage.

Stage 6 uses Foundry memory. This guide switches the same agent to an external memory service, using [Empirical](https://empirical.gauzza.com/docs/rest-api) as the example. The engagement ledger, context provider, and memory tools stay the same. Only the backend and its connection settings change.

Changing the provider does not migrate or delete memories. Switching to a new store starts without the old provider's context; switching back reconnects the old store if you retained it.

## What stays the same

The sample's `MemoryBackend` interface in `engagement/memory.py` has four operations:

| Operation | Contract |
|---|---|
| `recall(query, top_k)` | Search and return at most `top_k` normalized `Memory` entries |
| `recent(kind, limit)` | Return entries of one kind, newest first |
| `remember(text, kind, author, tags)` | Save an entry and return its stable ID and metadata |
| `forget(memory_id)` | Delete an entry and report whether it existed |

`RecallProvider` and `make_tools` depend on this interface, not a particular service. The standing-instruction rules, context budgets, provenance tags, and deletion guard remain in the agent's code. A provider adapter translates service-specific responses into the `Memory` dataclass.

## Why use REST for this example?

Empirical offers REST, MCP, and a CLI. The sample uses REST through `httpx` so a scheduled hosted agent can call memory without a browser login or a separate CLI process.

| Surface | Use in this sample |
|---|---|
| REST adapter | Runtime reads, writes, searches, and deletes behind `MemoryBackend` |
| Empirical CLI | Create the workspace and credential, then inspect entries during development |
| MCP | An option for clients with MCP discovery and authentication; not wired into this agent |

The implemented adapter uses `Authorization: Bearer <key>` and `x-workspace-id` for a dedicated workspace. The installed Empirical CLI supports named permanent keys for automation. Its public REST overview currently recommends OAuth bearer tokens for new clients; confirm supported authentication and endpoints when adapting this example. The sample's existing adapter does not implement OAuth token refresh.

The provider's workspace scopes the requests, but its API key is an account credential, not a workspace-only credential. Keep the key private even when the workspace contains only synthetic data.

## Private data boundary

With this backend, memory entries go to Empirical, outside the Foundry project and your Azure tenant. Only use synthetic data unless your organization has approved that transfer. This includes preferences or outcomes derived from customer conversations, not just customer records copied directly from the ledger.

The memory service used by your coding assistant is separate from the deployed sample agent's workspace. Create a dedicated workspace for the sample.

## Before you start

- Complete [stage 6](06-add-memory.md) and its memory checks.
- Have an Empirical account and Node.js/npm for the setup CLI.
- Use the `hosted` azd environment for deployment.
- Keep credentials out of source control, terminal recordings, and shared output.

## Step 1: Create an Empirical workspace and named key

Install the CLI and sign in:

```powershell
npm install -g @empirical-gauzza/cli
empirical auth login
empirical workspace create persistent-agent --description "Memory for the engagement review agent"
```

Save the workspace ID returned by the command. You can list workspaces again with `empirical workspace list`.

Create a named automation key:

```powershell
empirical auth rotate-key --name persistent-agent
```

This creates an additional key. Do not use `--replace-all`, which revokes other keys. The new key is displayed once; store it securely.

## Step 2: Configure the hosted azd environment

From the repository root:

```powershell
$env:AZURE_DEV_USER_AGENT = 'microsoft_foundry_skill'
azd env set EMPIRICAL_WORKSPACE_ID "<workspace-id>" -e hosted
azd env set ENGAGEMENT_MEMORY empirical -e hosted
```

Set the key without placing its literal value in a command saved in shell history:

```powershell
$key = Read-Host "Empirical API key" -MaskInput
azd env set EMPIRICAL_API_KEY "$key" -e hosted
Remove-Variable key
```

The value is stored in the ignored `.azure` environment, not encrypted by the fact that the folder is ignored. Protect local access to it. Do not use `azd env get-values` in shared logs because it can print secrets.

## Step 3: Add the Foundry project connection

The full sample already contains this configuration. When starting from the Foundry-only Stage 6 configuration, add the following to the agent service's `env` map:

```yaml
ENGAGEMENT_MEMORY: ${ENGAGEMENT_MEMORY}
EMPIRICAL_WORKSPACE_ID: ${EMPIRICAL_WORKSPACE_ID}
EMPIRICAL_API_KEY: $${{connections.empirical.credentials.key}}
```

Keep the agent's existing dependencies and add `empirical`:

```yaml
uses:
  - ai-project
  - empirical
```

Under `services`, add the connection alongside the agent and project services:

```yaml
empirical:
  host: azure.ai.connection
  uses:
    - ai-project
  category: CustomKeys
  target: https://empirical.gauzza.com
  authType: CustomKeys
  credentials:
    keys:
      key: ${EMPIRICAL_API_KEY}
```

azd creates or updates the Foundry connection from the environment value. Foundry resolves the connection reference for the hosted process. The agent definition contains a reference, not the key.

Keep both dollar signs in `$${{connections.empirical.credentials.key}}`: they prevent azd from trying to substitute the Foundry expression itself. Credentials must be nested under `credentials.keys`.

Foundry-only settings such as the embedding deployment name are unused by `EmpiricalMemory`. You can retain those settings to make switching back easier.

## Step 4: Deploy the connection and agent

The adapter and `httpx` dependency are included in the sample. No additional runtime service, MCP server, or CLI install is needed in the agent container.

```powershell
$env:AZURE_DEV_USER_AGENT = 'microsoft_foundry_skill'
azd deploy empirical -e hosted --no-prompt
azd deploy agent-framework-agent-basic-responses -e hosted --no-prompt
```

The first command upserts the connection. The second deploys an agent version with the selected backend and connection reference. Avoid deploying this connection from an azd environment that has no key.

## Step 5: Check the switch

Use the same [cross-session checks from stage 6](06-add-memory.md#check-your-work). Save a test instruction, recall it in a new session and conversation, and ask the agent to forget it. Existing Foundry memories will not appear in Empirical.

You can inspect the provider independently of the agent:

```powershell
$env:EMPIRICAL_WORKSPACE_ID = azd env get-value EMPIRICAL_WORKSPACE_ID -e hosted
empirical memory list --tags "agent:engagement-review" --limit 10 --format table
Remove-Item Env:EMPIRICAL_WORKSPACE_ID
```

Use `agent:<your-name>` if you changed `ENGAGEMENT_AGENT_NAME`. Check entry text, kind, and author instead of treating a successful tool call as proof that the right memory was saved.

## Optional: Run locally

Foundry connection references are not resolved when the agent runs locally. Set the workspace and backend in the local azd environment, and supply the key in the shell only for that run:

```powershell
$env:AZURE_DEV_USER_AGENT = 'microsoft_foundry_skill'
azd env set ENGAGEMENT_MEMORY empirical -e src-dev
azd env set EMPIRICAL_WORKSPACE_ID "<workspace-id>" -e src-dev
$env:EMPIRICAL_API_KEY = azd env get-value EMPIRICAL_API_KEY -e hosted
azd ai agent run -e src-dev --no-client
```

Use the local endpoint or Inspector address printed by azd to perform the memory checks. After stopping the process:

```powershell
Remove-Item Env:EMPIRICAL_API_KEY
```

This local agent writes to the same Empirical workspace as the hosted agent. Use a separate workspace if you want isolated test memories. Keep memory off when using unapproved real customer data.

## Switch back to Foundry

Keep or restore the Foundry embedding model, project managed-identity role assignment, and agent environment mapping from [stage 6](06-add-memory.md). Then:

```powershell
$env:AZURE_DEV_USER_AGENT = 'microsoft_foundry_skill'
azd env set ENGAGEMENT_MEMORY foundry -e hosted
azd deploy agent-framework-agent-basic-responses -e hosted --no-prompt
```

A new session uses the original Foundry store and scope. No entries are copied from Empirical. If you also changed `src-dev`, restore its backend separately.

If you no longer want any Empirical dependency, remove its service from `azure.yaml`, its entry from the agent's `uses`, and its runtime environment entries. Removing source configuration does not by itself delete the existing project connection, revoke its key, or delete workspace data.

## Add a different provider

Implement `MemoryBackend` in a new adapter and add an explicit choice to `get_backend()`. Reuse `RecallProvider`, `make_tools`, and the normalized `Memory` type. Do not put service-specific calls into review rules or customer tools.

Preserve these contracts:

- Stable IDs and timestamps, kind, author, and provenance tags survive a save/read round trip.
- `recent` retrieves by kind in newest-first order; semantic search is not a substitute for loading standing instructions.
- Requests are scoped to the intended deployment. Authentication alone does not provide tenant or owner isolation.
- Errors reach the existing logging and tool-error paths, rather than looking like an empty successful result.
- Delete behavior is explicit, and the same-turn shown-ID guard remains in the tool layer.

Add focused adapter tests for serialization, workspace/scope selection, missing records, and service errors. The existing fake-backend tests in `tests/test_memory.py` cover the shared recall and tool behavior. An adapter still needs live service checks; passing shared tests does not establish authentication or API compatibility.

## Troubleshooting and cleanup

| Symptom | Check |
|---|---|
| Startup says `EMPIRICAL_API_KEY` is missing | Check the runtime `env` entry and project connection. Locally, set the shell variable before starting the process. |
| A local call sends the literal connection expression | The local host does not resolve Foundry connections. Supply the shell key as shown above. |
| Connection deployment fails with `400` | Check `credentials.keys.key` and the selected azd environment. |
| REST requests return `401`, or search fails | Check the key, workspace access, and provider's current API contract. Do not repeatedly retry a rejected write. |
| A new session cannot see old Foundry memories | The switch changes stores; it does not migrate data. |

Switch the agent back to Foundry or disable memory before revoking its active key. Inspect named keys with `empirical auth list-keys`, then revoke only the sample's key with `empirical auth revoke-key --key-id <key-id>`. Removing the workspace deletes more than one test entry: use that operation only when you intend to remove the workspace's data.

Empirical has its own billing and retention rules. Turning off the adapter does not delete memories or cancel provider charges.

## Sources

- [Empirical REST API](https://empirical.gauzza.com/docs/rest-api)
- [Empirical MCP server](https://empirical.gauzza.com/docs/mcp-server)
- [Empirical CLI](https://empirical.gauzza.com/docs/cli-details)
- [Hosted-agent environment variables](https://learn.microsoft.com/azure/foundry/agents/how-to/configure-hosted-agent-env-variables)
