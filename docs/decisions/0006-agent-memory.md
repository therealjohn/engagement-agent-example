# Agent memory

Use a memory store for standing instructions and preferences that should survive a new conversation. Keep records with authoritative IDs and dates, such as a customer follow-up, in the engagement ledger.

## Decision

The agent's code defines a small memory interface, `MemoryBackend`, with four operations: `recall` (search), `recent` (newest entries of one kind), `remember`, and `forget`. `ENGAGEMENT_MEMORY` selects the implementation:

| Value | Backend | Data location |
|---|---|---|
| `none` (default) | Memory off | Nothing stored |
| `foundry` | [Foundry memory](https://learn.microsoft.com/azure/foundry/agents/concepts/what-is-memory) (preview), the main step 6 path | Your Foundry project, one memory store and scope per deployment |
| `empirical` | [Empirical](https://empirical.gauzza.com/docs/rest-api) over REST, the optional provider example | Empirical, outside your Azure tenant, one workspace per deployment |

[Add Foundry memory](../build/06-add-memory.md) to use the project's Memory Store API, or [switch to an external provider](../build/other-memory-services.md). The same context provider and tools work with either backend:

- An Agent Framework context provider, `RecallProvider`, adds a "Saved memories" message before each run with four sections: Instructions (in full), Profile (the user's preferences within a character budget, with a note when some are left out), Recent outcomes, and Related (search results for the request).
- The model gets three tools: `recall_memories`, `remember`, and `forget_memory`. `complete_follow_up` records the outcome the user describes.
- Each entry has a kind: `instruction`, `preference`, `lesson`, `outcome`, or `context`, and an author: `user` or `agent`. Provenance tags record the agent, kind, author, account, source, and session.
- Only the user can create an instruction. The Instructions section is the only one presented as rules; everything else is presented as data.
- `forget_memory` deletes only entries shown in the same turn.
- The Foundry adapter uses the Memory Store API's item operations with Entra authentication. It creates explicit entries rather than automatically extracting every conversation.
- If Empirical is selected, its API key is stored in a Foundry project connection, created by `azd deploy` from the azd environment, and passed to the agent as a connection reference.

## Reasons

- Foundry memory uses the project's Entra authentication so you don't need a separate provider key. The item APIs let the sample decide when to write an entry instead of extracting memories from every conversation.
- One context provider over the `MemoryBackend` interface lets you change stores without rewriting the tools or changing the recall budget. A separate ledger remains the source of truth for engagement records.

## Alternatives considered

| Option | Why not chosen |
|---|---|
| Agent Framework `FoundryMemoryProvider` only | The sample instead needs explicit writes, provenance, and a provider-independent recall policy. A custom context provider over the Memory Store API makes those choices visible. |
| Agent Framework experimental file-based memory (`MemoryContextProvider`) | Organizes memory as topic files on disk. A hosted session's disk isn't shared across sessions, and the format doesn't carry provenance per entry. |
| Direct Empirical MCP integration | Requires a separate MCP authentication and tool integration path. The sample instead keeps provider access behind its existing memory interface and guardrails. |
| Empirical CLI in the container | Adds Node.js to the image and a process call per operation, for the same REST calls. The CLI, its skills, and its hooks are for coding agents. |
| Memory in the engagement tables | Possible, but the application would have to provide search and ranking. A separate store lets you clear memories without changing the ledger. |

## Consequences

- With Empirical, memory entries leave your Azure tenant. Review [which services receive pilot data](../private-data.md) before selecting any provider for customer records.
- The model chooses the author of an entry, so a prompt injection in a request could save text labeled as a user instruction. Provenance tags, inspection, and the same-turn deletion guard help review entries; they do not validate writes against a trusted source.
- Recall doesn't guarantee compliance. Check that plans follow saved instructions, not only that the instructions are listed.
- Memories don't move between backends. Switching starts with an empty memory.
- One deployment has one owner, as in 0002. The Empirical workspace and the Foundry scope aren't separated by user.
- Consolidation (merging duplicates, expiring stale entries) isn't implemented. Users remove entries by asking the agent or with the CLI.
- If proactive messages need deduplication, record what the agent has already raised in the ledger rather than in memory.
