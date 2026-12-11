# 0002: Engagement state store

**Status:** Accepted (2026-12-10), revised 2026-12-11. SQLite and JSON implemented locally in stages 2 to 4. Azure Table and Blob Storage for the hosted agent are implemented in stage 5 and tested on the hosted agent.

## Question

Where does the agent keep accounts, signals, commitments, accepted follow-ups, and review plans between runs, so that every session, routine run, and Teams conversation sees the same data?

## Decision

The storage backend depends on where the agent runs. One setting, `ENGAGEMENT_STORAGE`, selects it, and the review logic uses the same interfaces for both.

| Data | Local (`ENGAGEMENT_STORAGE` unset or `local`) | Hosted in Foundry (`ENGAGEMENT_STORAGE=azure`) |
|---|---|---|
| Accounts, signals, commitments | JSON files in the private data folder | Azure Table Storage, one table per record type |
| Accepted follow-ups | SQLite in the private data folder | Azure Table Storage, table `followups` |
| Review plans | Markdown files in the private data folder | Azure Blob Storage, container `plans` |

- azd provisions the storage account from Bicep in `infra/`, which stage 5 adds with `azd ai agent init --infra`. Each azd environment gets its own account.
- The account allows only Microsoft Entra ID access (shared keys disabled). The agent uses its own agent identity. A `postdeploy` hook in `azure.yaml` grants that identity Storage Table Data Contributor and Storage Blob Data Contributor on the account, because the identity exists only after deployment. Bicep grants the same roles to the person who provisions.
- Each deployment has one owner (see Consequences), so all rows use one partition key, `default`.
- When the tables are empty, the hosted agent seeds them from the synthetic sample data deployed with the code.

## Reasons

- Engagement state is the agent's ledger (see "Keep a task ledger outside the context window" in the [conceptual guide](../persistent-agents-guide.md)). It must be queryable, correctable by you, and deletable, so it lives in a store we control rather than only in model memory or conversation history.
- A hosted session's filesystem persists only within that session, and Foundry deletes inactive sessions after 30 days. A routine run or a new Teams conversation can start a new session, so the ledger must live outside every session.
- Table Storage fits the data: small records looked up by ID or filtered by a few fields, with no service to manage and a cost of a few cents a month at this size. Blob Storage holds each plan as a readable Markdown file, like the local output folder.
- Locally, files and SQLite need no Azure resources, so stages 2 to 4 run on your machine with private data that never leaves it.

## Alternatives considered

| Option | Why not chosen |
|---|---|
| SQLite in the hosted session's `$HOME` | Data is per session. A routine run or new conversation in another session can't see it. |
| SQLite on an Azure Files share | SQLite's file locking is unreliable over network file shares, and the container would need a mounted share. |
| Azure Cosmos DB | Supports the same model with richer queries, but adds cost and configuration we don't need for one owner and a few hundred records. Reasonable if the data grows or several users share one deployment. |
| Foundry hosted-agent state store | Key-value checkpoints; we need queries across accounts, status, and dates. |
| Foundry memory only | Memory suits recalled preferences and facts, not an authoritative ledger with owners and due dates. |

## Consequences

- Each person deploys their own agent, storage account, and Teams app, and creates their own routines. Data isn't separated by user inside one deployment. Supporting several users in one deployment would need a partition per user and on-behalf-of access to user data; that's out of scope for this sample.
- The local and hosted data are separate. Private data from stage 3 stays on your machine; the hosted agent starts from the synthetic seed.
- Deploying needs Owner or User Access Administrator on the resource group to create the role assignments.
- To reset hosted data, delete the table rows or the storage account. Deleting a session doesn't affect it.
