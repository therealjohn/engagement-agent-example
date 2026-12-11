# 0008: Microsoft 365 work context

**Status:** Proposed (2026-12-11). Code is unit tested; the Work IQ connection, consent flow, and routine identity have not been tested end to end.

## Question

How should the agent read customer conversations in Microsoft 365, and what may it change without being asked?

## Requirements

| Requirement | Reason |
|---|---|
| Read meetings, transcripts, chats, and email | Most customer commitments are made in these places, not in the engagement ledger. |
| Respect each user's Microsoft 365 permissions | The agent must see only what the person it works for can see. |
| Run without a person present | A four-hour routine is what makes the agent proactive. |
| Keep every outbound action human-approved | A misread transcript must not reach a customer. |
| Keep the rest of the sample working without Work IQ | Not every reader has a Copilot license or an admin who can register an app. |

## Decision

Connect [Work IQ](https://learn.microsoft.com/microsoft-365-copilot/extensibility/workiq-overview) through a Foundry OAuth2 connection and toolbox, declared in `azure.yaml` with no condition so `azd up` deploys them. The connection uses a bring-your-own Entra app registration as the OAuth client; its client ID and secret live only in the azd environment and the Foundry connection. The agent calls Work IQ through one function tool, `ask_work_iq`, which opens the toolbox per call and returns a consent link as text when the caller hasn't signed in. Readers who skip this stage remove the three Work IQ services from `azure.yaml`; the agent loads the Work IQ tools only when the toolbox endpoint is set.

A `work-scan` routine runs every four hours on weekdays with the creator's identity. It may create or complete follow-ups only through dedicated tools that require evidence and a source key, skip handled sources, and cap new follow-ups per scan. Email is draft-only. Reminders go through the stage 8 Teams message tool.

## Options considered

| Option | Decision |
|---|---|
| Work IQ through a Foundry toolbox | Chosen. One delegated permission covers meetings, transcripts, chats, and mail, and azd can declare the connection and toolbox. |
| Microsoft Graph with application permissions | Rejected. Tenant-wide mail and chat access is far broader than one person's agent needs, and transcripts would require separate parsing. |
| Microsoft Graph with delegated permissions | Not chosen. It needs several scopes and per-workload code for search and transcripts that Work IQ already provides. |
| Attach the toolbox directly as an agent tool | Rejected. Foundry connects it at the start of every turn, so a caller without consent loses the whole turn. |
| Reuse the stage 8 Teams bot identity as the OAuth client | Rejected. azd binds the bot to the agent instance identity, which can't hold a client secret or web redirect URI. |
| Create the connection in the Foundry portal | Rejected. azd declares the same OAuth2 fields, so one `azd up` deploys the connection, toolbox, agent, and routine. The portal is used only to read the connection's redirect URL. |
| Let the scan send email | Rejected. Drafts keep a person between Microsoft 365 content and any customer-facing message. |

## Consequences

- Work IQ answers depend on per-user consent. The playground and routine act as the deployer; the web app's managed identity and the Teams bot may not be able to use Work IQ. This is unverified.
- Work IQ content is untrusted input. The instructions forbid following instructions found in it, and the scan tools require evidence for every change.
- Work IQ use consumes Copilot Credits and may require Microsoft 365 Copilot licensing.
- Work IQ answers can be copied into engagement notes and drafts, which moves Microsoft 365 content into Azure storage.
