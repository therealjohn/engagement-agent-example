# Microsoft 365 work context

Use Work IQ when the agent needs evidence from meetings, chats, or email that's missing from the engagement ledger. The Foundry connection uses delegated consent, so the agent reads with the signed-in user's Microsoft 365 permissions. That read access doesn't grant permission to send email or make calendar changes.

## Requirements

| Requirement | Reason |
|---|---|
| Read meetings, transcripts, chats, and email | A recent commitment may not have been recorded in the ledger yet. |
| Respect each user's Microsoft 365 permissions | The agent must see only what the person it works for can see. |
| Keep every outbound action human-approved | A misread transcript must not reach a customer. |
| Keep the rest of the sample working without Work IQ | Not every reader has a Copilot license or an admin who can register an app. |

## Decision

Connect [Work IQ](https://learn.microsoft.com/microsoft-365-copilot/extensibility/workiq-overview) through a Foundry OAuth2 connection and toolbox. The connection uses a separate Entra app registration as its OAuth client. The agent opens the toolbox when it needs Work IQ, so requests that only need CRM data can still work without Work IQ consent. If you skip Work IQ, remove its services and agent mappings from `azure.yaml`.

Run a scan interactively with a consented user. The [durable scan](../build/14-make-the-work-scan-durable.md) checks evidence, skips handled sources, and limits new follow-ups. Email stays draft-only. The sample's `work-scan` schedule is disabled because a scheduled caller's access to the owner's Work IQ token must be verified separately.

## Options considered

| Option | Decision |
|---|---|
| Work IQ through a Foundry toolbox | Chosen. One delegated permission covers meetings, transcripts, chats, and mail, and azd can declare the connection and toolbox. |
| Microsoft Graph with application permissions | Not selected. The sample needs access on behalf of one user, not independent mail and chat permissions for the service. |
| Microsoft Graph with delegated permissions | Not chosen. It needs several scopes and per-workload code for search and transcripts that Work IQ already provides. |
| Attach the toolbox directly as an agent tool | Rejected. Foundry connects it at the start of every turn, so a caller without consent loses the whole turn. |
| Reuse the step 8 Teams bot identity as the OAuth client | Rejected. azd binds the bot to the agent instance identity, which can't hold a client secret or web redirect URI. |
| Create the connection in the Foundry portal | Rejected. azd declares the same OAuth2 fields, so one `azd up` deploys the connection, toolbox, agent, and routine. The portal is used only to read the connection's redirect URL. |
| Let the scan send email | Rejected. Drafts keep a person between Microsoft 365 content and any customer-facing message. |

## Consequences

- A successful playground call establishes access only for that caller. It doesn't establish access for a routine, the web app's managed identity, the Teams bot, or the Functions worker.
- Treat messages and transcripts as untrusted input. [Read-only helpers](0013-helper-agents.md) return summaries or proposals, and code validates proposals before a scan changes records.
- Work IQ use consumes Copilot Credits and may require Microsoft 365 Copilot licensing.
- Work IQ answers can be copied into engagement notes and drafts, which moves Microsoft 365 content into Azure storage.
