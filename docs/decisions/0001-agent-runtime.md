# 0001: Agent runtime

**Status:** Accepted on 2026-12-10, with one change from the proposal: the routine runs daily, not weekly. Not yet verified by a working build.

**Evidence checked:** Microsoft Learn pages listed under [Sources](#sources), read on 2026-12-10. Foundry features change often; recheck preview status and regional support before you build.

## Question

Which Foundry agent option should run the customer engagement agent, and what role, if any, should Microsoft Agent 365 play?

## What this use case requires

The requirements come from the [project definition](../project-definition.md) and the [conceptual guide](../persistent-agents-guide.md).

| Requirement | Why it matters here |
|---|---|
| Runs on a schedule with nobody signed in | The daily review must happen whether or not you open a chat. |
| Structured state that outlives any conversation | Accounts, opportunities, commitments, owners, and next-action dates must be queryable, correctable, and deletable. A chat transcript is not a ledger. |
| Approval enforced by code | Sending email or booking a meeting must wait for your approval even if the model asks to proceed. Instructions alone can't guarantee that. |
| Same code runs on synthetic and private data | You test with real customers from a private data folder; the public sample uses fixtures. See [private data](../private-data.md). |
| Local development first | Each stage should be testable on your machine before anything is deployed. |
| Later: act in Microsoft 365 | Drafting email and scheduling calls eventually need mail and calendar access. |

## Options evaluated

### Prompt agent with the default runtime

A [prompt agent](https://learn.microsoft.com/azure/foundry/agents/concepts/prompt-agents) is a saved, versioned definition (model, instructions, tools). Foundry runs the orchestration; you don't deploy code.

Strengths for this use case:

- Fastest way to iterate on instructions and output format in the Foundry playground.
- Versioning, conversations, tracing, and agent identity come with the resource.
- Can be started by a [routine](https://learn.microsoft.com/azure/foundry/agents/concepts/routines) on a recurring schedule.

Weaknesses for this use case:

- The agent reaches data only through tools. [Function tools](https://learn.microsoft.com/azure/foundry/agents/how-to/tools/function-calling) are executed by the calling application, so an unattended routine run has no process to answer them. (This is our reading of the function-calling model; we will confirm it if we test this path.) Unattended access to state and telemetry would therefore need MCP servers that we write and host.
- Once we host MCP servers for state and data, we are writing and operating code anyway, but approval rules would still sit in instructions rather than in the code that performs actions.

Fit: good for prototyping prompts; weak as the runtime for a stateful agent with governed side effects.

### Prompt agent with the Microsoft Copilot harness (preview)

The [Copilot harness](https://learn.microsoft.com/azure/foundry/agents/how-to/use-tools-skills-copilot-harness) is an optional managed runtime for prompt agents. It adds built-in file, shell, web-fetch, and subagent tools, plus skills, inside a Foundry-operated sandbox.

Strengths for this use case:

- Handles open-ended, multi-step work without writing orchestration code, for example researching an account before a call.
- Skills package reusable procedures, which suits checklists such as "prepare for a renewal conversation".

Weaknesses for this use case:

- Preview, without an SLA. The harness can be selected only when the agent is created, and bring-your-own-model isn't supported.
- New agents get all five harness tools, including shell commands, unless you restrict them. With customer data in scope, that is a larger surface than this agent needs.
- The per-conversation workspace isn't a durable output store, according to the harness documentation. Engagement state would still live elsewhere, reached through tools.
- It inherits the prompt-agent limits above: the harness coordinates tools, but our code doesn't enforce the approval and state rules.

Fit: not the core runtime. Worth revisiting for a narrow, read-only research capability that the main agent calls.

### Hosted agent

A [hosted agent](https://learn.microsoft.com/azure/foundry/agents/concepts/hosted-agents) is our own code (Microsoft Agent Framework, LangGraph, or custom) deployed to Foundry Agent Service as a container or code package.

Strengths for this use case:

- Our code owns the run lifecycle: load state, compute candidates deterministically, ask the model for judgment, validate its output, and enforce approvals before any action.
- Supports routines for the daily schedule and a built-in reminder tool so the agent can schedule its own follow-up check.
- Each agent gets a dedicated Entra agent identity, so it can reach Azure resources (for example Azure Storage) through role assignments instead of keys.
- Provides a durable state store, resilient long-running execution, and per-session persisted files. We still plan to keep engagement state in our own database (see [0002](0002-engagement-state-store.md)) because it must be queryable and deletable by us.
- The same agent can expose Responses for programmatic use and an Activity channel for Microsoft Teams later.
- Only hosted agents can be published as Agent 365 autopilots, which keeps that option open.

Weaknesses for this use case:

- More to build and operate: code, dependencies, packaging, deployment, and version management.
- Several supporting features (routines, reminder tool, resilience) are newer; check their status before relying on them.

Fit: strongest match for the requirements.

### Responses API without a saved agent

The application calls the [Responses API](https://learn.microsoft.com/azure/foundry/agents/quickstarts/responses-api) directly and supplies the model, instructions, and tools on each request.

This is useful for local experiments, but it has no saved agent resource, so it can't use routines, agent versioning, or the Copilot harness. It doesn't meet the scheduling requirement by itself.

### Microsoft Agent 365

[Agent 365](https://learn.microsoft.com/azure/foundry/agents/concepts/agent-365-integration) isn't a runtime. It is the enterprise control plane for agents: registry, access control, visualization, Microsoft 365 interoperability, and security through Defender and Purview.

What it would add here:

- Registry sync: published Foundry agents appear in the Agent 365 registry automatically.
- Autopilots: a hosted agent can be published as an autopilot blueprint. Each instance gets an Entra agent user account with its own mailbox, calendar, and Teams presence, so it can act in Microsoft 365 as itself when no user is signed in. See [What is an autopilot?](https://learn.microsoft.com/azure/foundry/agents/concepts/autopilot-overview)

Why it isn't required now:

- It needs an Agent 365 license and a global administrator to enable it, which many readers of a public sample won't have.
- Activity data moves from the Foundry resource's region to the Entra tenant's geography. That matters when customer data is involved and should be a deliberate choice.
- The first stages draft plans for your review; they don't act in Microsoft 365.

When to revisit: at the outreach and scheduling stages. The agent will need a way to send mail and book meetings with no user signed in. The candidates are drafts you send yourself, delegated access when you invoke the agent interactively, or a personal autopilot with its own mailbox. Choosing a hosted agent now keeps all three open.

## Decision

Build the agent as a **Foundry hosted agent using Microsoft Agent Framework in Python**, started daily by a **Foundry routine**. Keep engagement state in our own database. Use the Foundry playground with a prompt agent only for prompt experiments; don't ship it as the runtime. Don't require Agent 365 for the sample; document it as an optional governance and Microsoft 365 identity layer.

During local development the agent runs as an ordinary Python process against a Foundry model deployment, so stages can be tested before anything is deployed.

Python was chosen because Agent Framework hosting, the Foundry samples for hosted agents, and data handling for telemetry fixtures are all well supported in it. C# is supported by Agent Framework and is a reasonable alternative if you adapt the sample.

## Consequences

- The sample includes application code, a container or code package, and deployment definitions (`azd`).
- Approval and state rules are enforced in code and can be unit-tested without a model.
- A daily cadence means each run must be cheap and quiet: it should report only what changed or needs action, not repeat the full plan every day. See [0005](0005-review-surface.md).
- Readers without Agent 365 can complete every stage. Readers with it can publish the same hosted agent later.

## To verify during the build

- A routine can invoke the hosted agent with a structured daily-review input.
- The hosted agent's identity can reach the state database with role-based access only.
- Traces for private runs don't capture content we haven't decided to retain (see [private data](../private-data.md)).
- Region availability for hosted agents, routines, and the chosen model in your Foundry project.

## Sources

- [Prompt agents in Foundry Agent Service](https://learn.microsoft.com/azure/foundry/agents/concepts/prompt-agents)
- [Use the Microsoft Copilot harness with prompt agents](https://learn.microsoft.com/azure/foundry/agents/how-to/use-tools-skills-copilot-harness)
- [Hosted agents in Foundry Agent Service](https://learn.microsoft.com/azure/foundry/agents/concepts/hosted-agents)
- [Routines in Foundry Agent Service](https://learn.microsoft.com/azure/foundry/agents/concepts/routines)
- [Microsoft Agent 365 integration with Foundry](https://learn.microsoft.com/azure/foundry/agents/concepts/agent-365-integration)
- [What is an autopilot in Microsoft Foundry?](https://learn.microsoft.com/azure/foundry/agents/concepts/autopilot-overview)
- [Agent Framework Durable Extension](https://learn.microsoft.com/agent-framework/hosting/durable-extension)
