# Stage 6: Add Foundry memory

**Status:** Implemented. The Foundry backend has been exercised against the live service from a local process; the hosted Foundry-memory path still needs an end-to-end check. The optional Empirical backend was tested locally and on the hosted agent.

At the end of this stage, the agent uses [Foundry memory](https://learn.microsoft.com/azure/foundry/agents/concepts/what-is-memory) (preview) to retain standing instructions, preferences, lessons, and outcomes between sessions. A new review can use that context without depending on an earlier conversation's filesystem or history.

Foundry memory is the main build-along path. To use another service afterward, follow [Use another memory service](other-memory-services.md), which uses Empirical as the example. Neither guide changes the engagement ledger from stage 5.

## Memory and the ledger

| Data | Store |
|---|---|
| Customers, signals, commitments, accepted follow-ups, and review plans | The authoritative engagement ledger from stage 5 |
| Standing instructions, preferences, lessons, and outcomes described in conversation | Foundry memory |
| Messages in the current conversation | Conversation/session history |

Memory is not another copy of the CRM. For example, "I prefer short rationales" belongs in memory; the due date of an accepted follow-up belongs in the ledger. Notes added to a customer's timeline also belong in the ledger.

The sample labels each memory as `instruction`, `preference`, `lesson`, `outcome`, or `context`. Provenance tags identify the author (`user` or `agent`), agent name, and, when available, account, source, and session.

## How memory reaches the agent

Foundry provides the memory store. The sample controls what to save and when to recall it through the Memory Store API, rather than automatically extracting every conversation into memory.

```mermaid
flowchart LR
    Q[Request] --> R[RecallProvider]
    R <-->|MemoryBackend| F[(Foundry memory store)]
    R --> C[Saved memories context]
    C --> A[Agent]
    A <-->|recall_memories / remember / forget_memory| F
    A --> L[(Engagement ledger)]
```

`engagement/memory.py` contains a provider-neutral `MemoryBackend` interface, the `FoundryMemory` adapter, the `RecallProvider` Agent Framework context provider, and three tools. The adapter uses the Foundry SDK's memory-store operations with Microsoft Entra authentication.

Before each run, `RecallProvider` loads:

| Section | Contents | Limit |
|---|---|---|
| Instructions | Standing rules attributed to the user | Up to 50 entries; retrieved entries are not trimmed for the profile budget |
| Profile | User preferences, newest first | Remaining space in a 4,000-character budget after instructions; omitted preferences are reported |
| Recent outcomes | Recent outcome entries | 10 |
| Related | Semantic matches for the request | 5, with duplicates of the preceding sections removed |

The agent can search further with `recall_memories`. It saves selected facts through `remember` and deletes entries through `forget_memory`. `complete_follow_up` records an outcome only when the user describes one.

The adapter creates a store on first use if it does not exist. Its default name is `engagement-memory`, with scope `owner`. User-profile memory is enabled and chat-summary memory is disabled for a new store. Instructions and lessons map to Foundry's procedural memory kind; other sample kinds map to user-profile memory. The sample preserves its finer-grained kind and author tags in the stored text.

This uses Foundry's item-level APIs, not a memory tool attached to a Foundry prompt agent. It also does not use Agent Framework's automatic `FoundryMemoryProvider`; the custom provider keeps explicit writes and the same recall behavior when you switch services. See [decision 0006](../decisions/0006-agent-memory.md).

## Limits and safety

- Memory is preview functionality. Check [current availability and compatible models](https://learn.microsoft.com/azure/foundry/agents/concepts/what-is-memory#limitations-and-quotas) for your project region.
- The fixed `owner` scope matches one owner per deployment. It is not automatically derived from the caller's identity and does not provide multi-user isolation.
- The code rejects an instruction attributed to the agent, but the model chooses the author field. This is not trusted-source verification.
- Deletion is limited to IDs shown by recall or search in the same turn. Ask the agent to search and forget an older entry in one request.
- Recall failures are logged and the run can continue without memory. A successful answer is not proof that memory worked.
- Retention and consolidation are service features, but this adapter does not configure a custom TTL or run a separate consolidation workflow. Review stored entries and the service defaults.

Use synthetic data first. Foundry memory stores entries in your project, but the model calls and data handling still need to meet your organization's policy. See [Private data boundary](../private-data.md).

## Before you start

- Complete [stage 5](05-deploy-to-foundry.md). The hosted agent and its ledger work.
- Have a compatible chat deployment and an embedding deployment in the Foundry project.
- Be signed in with `azd auth login` and `az login`.
- Have permission to create role assignments on the Foundry account and to use memory-store operations in the project.
- Run commands from the repository root unless directed otherwise.

## Step 1: Prepare a compatible embedding deployment

Foundry memory requires both a chat model and an embedding model. The adapter reads the chat deployment name from `AZURE_AI_MODEL_DEPLOYMENT_NAME`, which the agent already uses.

If you do not have an embedding deployment, create one in your Foundry project, for example `text-embedding-3-large`. Check model availability and quota in your region first. Follow [Deploy Foundry models](https://learn.microsoft.com/azure/foundry/foundry-models/how-to/deploy-foundry-models).

Record the **deployment name**, which can differ from the model name. Include the embedding deployment in your project's model configuration if you manage model provisioning through `azure.yaml`; preserve the existing chat deployment. Use the model version, SKU, and capacity supported by your project rather than copying values from a different region.

## Step 2: Give the project identity access to its models

There are two identity boundaries: your local identity or the hosted agent identity calls the memory API; the Foundry project's managed identity needs access to the models used by the memory service.

The Foundry project needs its system-assigned identity enabled. Give that identity the **Foundry User** role on the parent Foundry account using Bicep, not a manual role-assignment step after every deployment.

Create `infra/modules/foundry-memory-access.bicep`:

```bicep
param accountName string
param projectName string

var foundryUserRoleId = '53ca6127-db72-4b80-b1b0-d745d6d5456d'

resource account 'Microsoft.CognitiveServices/accounts@2025-04-01-preview' existing = {
  name: accountName

  resource project 'projects' existing = {
    name: projectName
  }
}

resource projectFoundryUser 'Microsoft.Authorization/roleAssignments@2022-04-01' = {
  name: guid(account.id, projectName, foundryUserRoleId)
  scope: account
  properties: {
    roleDefinitionId: subscriptionResourceId('Microsoft.Authorization/roleDefinitions', foundryUserRoleId)
    principalId: account::project.identity.principalId
    principalType: 'ServicePrincipal'
  }
}
```

Add the module alongside the storage module in `infra/main.bicep`:

```bicep
module foundryMemoryAccess 'modules/foundry-memory-access.bicep' = {
  name: 'foundry-memory-access'
  scope: resourceGroup(projectSubscriptionId, projectResourceGroupName)
  params: {
    accountName: accountName
    projectName: projectName
  }
}
```

Provision it from the hosted environment:

```powershell
$env:AZURE_DEV_USER_AGENT = 'microsoft_foundry_skill'
azd provision -e hosted
```

Role propagation can take several minutes. This module grants model access to the project identity; it does not replace the storage roles for the hosted agent.

## Step 3: Use the sample's memory implementation

The implementation is already included in `src/agent-framework-agent-basic-responses/engagement/memory.py`. If building along from stage 5, add that module and the memory tests from the sample. Keep the provider-independent interface even when only Foundry is enabled.

`FoundryMemory` uses `azure-ai-projects` and `azure-identity`, already installed through the sample's Foundry packages. Its operations are:

| Adapter method | Foundry operation |
|---|---|
| First use | Get the store, or create it if not found |
| `recall` | Search memories in the configured scope |
| `recent` | List by Foundry kind, then filter the sample's provenance kind |
| `remember` | Create an individual memory with provenance in the text prefix |
| `forget` | Delete the individual memory ID |

`get_backend()` selects Foundry only when `ENGAGEMENT_MEMORY=foundry`. An unset value or `none` leaves memory off. A misspelled provider name fails configuration rather than silently selecting a different backend.

## Step 4: Wire it into the agent

The sample's `main.py` already contains the wiring. Starting from the stage 5 agent, import `memory`, then load the configured backend before constructing the agent:

```python
memory_backend = memory.get_backend()
instructions = INSTRUCTIONS
memory_tools = []
context_providers = []
if memory_backend:
    instructions = f"{INSTRUCTIONS}\n\n{memory.INSTRUCTIONS}"
    memory_tools = memory.make_tools(memory_backend)
    context_providers = [memory.RecallProvider(memory_backend)]
```

Pass `instructions=instructions`, add `*memory_tools` to the existing tools, and pass `context_providers=context_providers` to `Agent`. Keep the engagement tools; memory does not replace them.

The async `complete_follow_up` tool first saves completion to the ledger, then calls `memory.record_outcome` with the user's outcome, account ID, and follow-up ID. If the memory write fails, completion remains saved and the reply reports that the outcome could not be stored.

## Step 5: Select Foundry in azd and azure.yaml

Set the hosted backend and embedding deployment name:

```powershell
$env:AZURE_DEV_USER_AGENT = 'microsoft_foundry_skill'
azd env set ENGAGEMENT_MEMORY foundry -e hosted
azd env set ENGAGEMENT_MEMORY_EMBEDDING_MODEL "<embedding-deployment-name>" -e hosted
```

Add these lines to the agent service's existing `env` map:

```yaml
ENGAGEMENT_MEMORY: ${ENGAGEMENT_MEMORY}
ENGAGEMENT_MEMORY_EMBEDDING_MODEL: ${ENGAGEMENT_MEMORY_EMBEDDING_MODEL}
```

Foundry injects the hosted project endpoint. Keep the existing `AZURE_AI_MODEL_DEPLOYMENT_NAME` mapping. No memory API key or external connection is needed.

The full sample currently includes Empirical connection configuration from the earlier deployment. For the Foundry-only path, remove the `empirical` service, its entry in the agent's `uses`, and the `EMPIRICAL_API_KEY` and `EMPIRICAL_WORKSPACE_ID` lines from the agent's `env`. This avoids requiring unused external credentials. Removing configuration does not delete any existing remote connection or memories.

Optional settings are `ENGAGEMENT_MEMORY_STORE` (default `engagement-memory`) and `ENGAGEMENT_MEMORY_SCOPE` (default `owner`). To override either in a hosted deployment, set it in azd **and** map it into the agent's `env`; setting it in the azd environment alone does not pass it to the process.

## Step 6: Check locally, then deploy

Run the existing memory tests:

```powershell
cd src\agent-framework-agent-basic-responses
uv run pytest -q tests\test_memory.py
cd ..\..
```

For a local run against the same Foundry store, select the same backend and embedding deployment in `src-dev`:

```powershell
$env:AZURE_DEV_USER_AGENT = 'microsoft_foundry_skill'
azd env set ENGAGEMENT_MEMORY foundry -e src-dev
azd env set ENGAGEMENT_MEMORY_EMBEDDING_MODEL "<embedding-deployment-name>" -e src-dev
azd ai agent run -e src-dev --no-client
```

Use the local endpoint or Inspector address printed by azd to perform the checks below. Your developer identity must be allowed to use the project's memory operations. A local agent with private input files can still send derived memories to Foundry when this backend is enabled.

The unit tests cover the shared memory logic, not live permissions. The Foundry backend has been exercised from a local process, but repeat the checks on your hosted deployment:

```powershell
$env:AZURE_DEV_USER_AGENT = 'microsoft_foundry_skill'
azd deploy agent-framework-agent-basic-responses -e hosted
```

Deploying only the agent avoids running the later web and routine services.

## Check your work

Use new sessions **and** new conversations to rule out conversation history. Each command names the agent service explicitly.

1. Save a standing instruction:

    ```powershell
    azd ai agent invoke agent-framework-agent-basic-responses "From now on, list at-risk accounts first in daily reviews. Save this as a standing instruction from me." --protocol responses --new-session --new-conversation -e hosted
    ```

2. Read it in a different session:

    ```powershell
    azd ai agent invoke agent-framework-agent-basic-responses "List the saved memories provided for this turn, with their ids, kinds, and authors." --protocol responses --new-session --new-conversation -e hosted
    ```

    Confirm the instruction appears under Instructions with author `user` and a memory ID. Repeating the test can create duplicates; remove the test entries afterward.

3. Ask the agent to run today's review. Confirm the result actually follows the saved instruction. Recalling a rule does not prove that the model applied it.

4. Complete a synthetic follow-up with an outcome, using its actual ID. For example: "Complete follow-up `<id>`. Outcome: the customer confirmed the rollout checklist is ready." In another new session, list the saved memories and confirm the outcome appears under Recent outcomes.

5. Ask: "Search for my test instruction about at-risk accounts and forget it. Reply with the id deleted." Start another new session and confirm it is no longer returned. Forget any synthetic outcome you created too.

If a turn succeeds but memory is absent, inspect the agent logs for `Memory recall failed` or a write error. Do not mark the memory check complete solely because the review succeeded.

## Turn memory off

```powershell
$env:AZURE_DEV_USER_AGENT = 'microsoft_foundry_skill'
azd env set ENGAGEMENT_MEMORY none -e hosted
azd deploy agent-framework-agent-basic-responses -e hosted
```

A new session has no memory tools or recalled context. Ledger data remains unchanged, and existing memories remain in the Foundry store. If you also use `src-dev`, disable memory there separately.

## Troubleshooting

| Symptom | Check |
|---|---|
| Startup says the embedding model setting is missing | Set its deployment name in the selected azd environment and map `ENGAGEMENT_MEMORY_EMBEDDING_MODEL` in the agent's `env`. |
| Memory fails with `401` mentioning account managed identity or a model connection | Check the project's system identity and Foundry User assignment on the parent account; allow time for propagation. |
| Memory API returns `403` | Check the calling identity's permission for memory-store operations, independently of storage-table roles. |
| The store or model cannot be used | Check region availability, compatible chat and embedding deployments, and quota. The adapter does not reconfigure a store that already exists with different models. |
| An old session still uses another backend | Start a new session and conversation after deploying the new agent version. |
| Forget rejects an ID | Ask the agent to search and forget in the same turn so the ID is visible to the tool. |
| The agent saves a note as memory | Ask for a customer timeline note explicitly. The authoritative note belongs in engagement storage, not memory. |

## Costs and cleanup

Foundry memory uses the chat and embedding deployments configured for its store. Review [current memory pricing and preview terms](https://learn.microsoft.com/azure/foundry/agents/concepts/what-is-memory#pricing). Recalling memories also adds context tokens to agent runs.

Disabling memory does not delete the store. Delete individual test entries through the agent, or use the [Memory Store API's management operations](https://learn.microsoft.com/azure/foundry/agents/how-to/memory-usage#manage-memory-items) to inspect and remove data deliberately. A store can be shared across scopes; do not delete it unless all of its contents are disposable.

## What's next

Continue to [stage 7: Add the web app](07-add-web-app.md). To explore a different provider without changing the agent's memory tools or recall policy, use [another memory service](other-memory-services.md).
