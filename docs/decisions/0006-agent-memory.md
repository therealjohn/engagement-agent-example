# 0006: Agent memory

**Status:** Implemented, revised 2026-12-11. Foundry memory is the primary stage 6 path; its backend has been exercised against the live service from a local process, not verified end to end on the hosted agent. The optional Empirical adapter was tested locally and on the hosted agent.

## Question

How does the agent keep what it learns about the user and the accounts between sessions, in a way that can be inspected, corrected, and moved to another memory service later?

## Decision

The agent's code defines a small memory interface, `MemoryBackend`, with four operations: `recall` (search), `recent` (newest entries of one kind), `remember`, and `forget`. `ENGAGEMENT_MEMORY` selects the implementation:

| Value | Backend | Data location |
|---|---|---|
| `none` (default) | Memory off | Nothing stored |
| `foundry` | [Foundry memory](https://learn.microsoft.com/azure/foundry/agents/concepts/what-is-memory) (preview), the main stage 6 path | Your Foundry project, one memory store and scope per deployment |
| `empirical` | [Empirical](https://empirical.gauzza.com/docs/rest-api) over REST, the optional provider example | Empirical, outside your Azure tenant, one workspace per deployment |

The [Stage 6 guide](../build/06-add-memory.md) selects Foundry. A separate [external-memory guide](../build/other-memory-services.md) explains switching to Empirical and back. The checked-in deployment configuration still reflects the existing Empirical deployment; this documentation change does not switch a running agent. On top of the interface:

- An Agent Framework context provider, `RecallProvider`, adds a "Saved memories" message before each run with four sections: Instructions (in full), Profile (the user's preferences within a character budget, with a note when some are left out), Recent outcomes, and Related (search results for the request).
- The model gets three tools: `recall_memories`, `remember`, and `forget_memory`. `complete_follow_up` records the outcome the user describes.
- Each entry has a kind: `instruction`, `preference`, `lesson`, `outcome`, or `context`, and an author: `user` or `agent`. Provenance tags record the agent, kind, author, account, source, and session.
- Only the user can create an instruction. The Instructions section is the only one presented as rules; everything else is presented as data.
- `forget_memory` deletes only entries shown in the same turn.
- The Foundry adapter uses the Memory Store API's item operations with Entra authentication. It creates explicit entries rather than automatically extracting every conversation.
- If Empirical is selected, its API key is stored in a Foundry project connection, created by `azd deploy` from the azd environment, and passed to the agent as a connection reference.

## Reasons

- The ledger from [0002](0002-engagement-state-store.md) holds records the tools look up exactly. Preferences, corrections, and outcomes in the user's words don't fit it, and the [conceptual guide](../persistent-agents-guide.md#6-memory) recommends keeping memory to what can't be looked up again.
- Agent Framework's extension point for memory is the context provider. Writing one provider over a thin interface keeps the agent independent of any memory service. Changing services means one new class and one setting.
- Foundry memory keeps the store in the Foundry project and uses Microsoft Entra ID, so it is the main path for this Microsoft-stack sample.
- Empirical provides the example of a different backend, with its own API and workspace selection. It demonstrates the adapter boundary without requiring an external service for the main build-along.
- Loading instructions in full and budgeting everything else follows the tiers in the conceptual guide: a proactive agent runs without the user present, so its standing rules can't be dropped silently.

## Alternatives considered

| Option | Why not chosen |
|---|---|
| Agent Framework `FoundryMemoryProvider` only | The sample instead needs explicit writes, provenance, and a provider-independent recall policy. A custom context provider over the Memory Store API makes those choices visible. |
| Agent Framework experimental file-based memory (`MemoryContextProvider`) | Organizes memory as topic files on disk. A hosted session's disk isn't shared across sessions, and the format doesn't carry provenance per entry. |
| Direct Empirical MCP integration | Requires a separate MCP authentication and tool integration path. The sample instead keeps provider access behind its existing memory interface and guardrails. |
| Empirical CLI in the container | Adds Node.js to the image and a process call per operation, for the same REST calls. The CLI, its skills, and its hooks are for coding agents. |
| Memory in the engagement tables | Possible, but would need search and ranking we'd have to build. Keeping memory separate also lets you delete it without touching the ledger. |

## Consequences

- With Empirical, memory entries leave your Azure tenant. Keep memory off, or use the Foundry backend, for real customer data unless Empirical is approved. See [Private data boundary](../private-data.md).
- The model chooses the author of an entry, so a prompt injection in a request could save text labeled as a user instruction. Provenance tags, inspection, and the same-turn deletion guard help review entries; they do not validate writes against a trusted source.
- Recall doesn't guarantee compliance. Check that plans follow saved instructions, not only that the instructions are listed.
- Memories don't move between backends. Switching starts with an empty memory.
- One deployment has one owner, as in 0002. The Empirical workspace and the Foundry scope aren't separated by user.
- Consolidation (merging duplicates, expiring stale entries) isn't implemented. Users remove entries by asking the agent or with the CLI.
- If proactive messages need deduplication, record what the agent has already raised in the ledger rather than in memory.
