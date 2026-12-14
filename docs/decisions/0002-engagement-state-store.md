# Engagement state store

Store engagement records outside chat history so the web app, a Teams conversation, and a background review all see the same follow-ups. Use JSON and SQLite when developing locally, then switch to Azure Table and Blob Storage without rewriting review rules.

## Decision

The storage backend depends on where the agent runs. One setting, `ENGAGEMENT_STORAGE`, selects it, and the review logic uses the same interfaces for both.

| Data | Local (`ENGAGEMENT_STORAGE` unset or `local`) | Hosted in Foundry (`ENGAGEMENT_STORAGE=azure`) |
|---|---|---|
| Accounts, signals, commitments | JSON files in the private data folder | Azure Table Storage, one table per record type |
| Accepted follow-ups | SQLite in the private data folder | Azure Table Storage, table `followups` |
| Review plans | Markdown files in the private data folder | Azure Blob Storage, container `plans` |

- azd provisions the storage account from Bicep in `infra/`, which step 5 adds with `azd ai agent init --infra`. Each azd environment gets its own account.
- The account allows only Microsoft Entra ID access (shared keys disabled). The agent uses its own agent identity. A `postdeploy` hook in `azure.yaml` grants that identity Storage Table Data Contributor and Storage Blob Data Contributor on the account, because the identity exists only after deployment. Bicep grants the same roles to the person who provisions.
- Each deployment has one owner (see Consequences), so all rows use one partition key, `default`.
- When the tables are empty, the hosted agent seeds them from the synthetic sample data deployed with the code.

## Why use both backends

- Table Storage handles small records that the sample reads by ID or filters by fields such as status. It also provides conditional writes for shared state. Blob Storage holds review plans as Markdown files.
- The hosted session's filesystem isn't shared across conversations. Azure Storage keeps the ledger available even when a run starts in a new session.
- JSON and SQLite let you exercise the review and persistence rules without provisioning Azure Storage. A local agent still sends [relevant input to the Foundry model](../private-data.md).

## Alternatives considered

| Option | Why not chosen |
|---|---|
| SQLite in the hosted session's `$HOME` | Data is per session. A routine run or new conversation in another session can't see it. |
| SQLite on an Azure Files share | SQLite's file locking is unreliable over network file shares, and the container would need a mounted share. |
| Azure Cosmos DB | Consider it if your query or partitioning requirements exceed the simple ID lookups and filters in this sample. |
| Foundry hosted-agent state store | Use it for checkpoints. The ledger needs queries across accounts, status, and dates. |
| Foundry memory only | Memory suits recalled preferences and facts, not an authoritative ledger with owners and due dates. |

## Consequences

- Each person deploys their own agent, storage account, and Teams app, and creates their own routines. Data isn't separated by user inside one deployment. Supporting several users in one deployment would need a partition per user and on-behalf-of access to user data; that's out of scope for this sample.
- The local and hosted stores are separate. Deploying the sample doesn't copy your pilot database or files into Azure Storage.
- Deploying needs Owner or User Access Administrator on the resource group to create the role assignments.
- To reset hosted data, delete the table rows or the storage account. Deleting a session doesn't affect it.
