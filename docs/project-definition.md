# Project definition

## Purpose

Build an opinionated Microsoft Foundry example that teaches persistent-agent engineering and can be adapted for real use. Readers should be able to follow the implementation stages or start with the completed example.

The technology-agnostic [design guide](persistent-agents-guide.md) explains the underlying patterns. This project will demonstrate selected patterns in a concrete Microsoft implementation.

## Example: customer engagement agent

The agent helps organize high-priority customer conversations over time, based on priority projects and accounts.

Its ongoing goal is to keep a useful pipeline of customer conversations moving: identify relevant engagement opportunities, coordinate with account managers, follow up on issues, and help ensure calls are scheduled. An email draft is a task within that responsibility, not the goal itself.

### Working success criteria

Use these as the initial baseline, subject to refinement during testing:

- Each priority account has a justified next engagement or an explicit reason to wait.
- Important signals and commitments have an owner and a next-action date.

Conversation count alone is insufficient: the agent should not create unnecessary meetings to increase a metric.

### Illustrative lifecycle

A telemetry signal, such as a usage spike, identifies a possible opportunity. The agent checks its relevance to current priorities and existing work, proposes a next action, and requests review when needed. Account-manager input, an issue update, or a scheduled call changes the engagement state. A later run uses that state to decide whether to follow up, wait, or close the opportunity.

This lifecycle is a design example, not implemented behavior.

## Confirmed project requirements

- Use Microsoft technologies and Microsoft Foundry.
- Publish a reusable GitHub example with documentation that can also be hosted on GitHub Pages.
- Provide conceptual documentation, an opinionated build-along, and reference documentation for the implemented sample.
- Make architecture decisions collaboratively and build in increments that can be understood and tested before continuing.
- Support testing with real private data without making that data part of the repository.
- Never include credentials in the repository.

## First working version: daily engagement review

The first version that does useful work is a daily engagement review (build-along stage 2). It reads priority accounts, telemetry signals, and open commitments, then produces a plan you review: which conversations need attention, why, and the proposed next step, or an explicit reason to wait.

It doesn't send messages or schedule meetings. Delivery in Teams, outreach, scheduling, and follow-through across days come in later stages, each with explicit approval rules. See the [build-along overview](build/README.md) for the full sequence.

## Decisions

Decisions are recorded in [decision records](decisions/README.md).

| Decision | Status |
|---|---|
| Agent runtime and language | [Accepted](decisions/0001-agent-runtime.md) |
| Engagement state store | [Accepted](decisions/0002-engagement-state-store.md) |
| Model access | [Accepted](decisions/0003-model-access.md) |
| Documentation site | [Accepted](decisions/0004-documentation-site.md) |
| Data sources: telemetry, CRM, account-manager input | [Stage 3](build/03-use-private-data.md) uses local data entry or file exports. Live integrations remain open. |
| Review surface: where you read and approve the plan | [Accepted: Teams](decisions/0005-review-surface.md) |
| Microsoft 365 actions and identity: mail and calendar | Open; decided before stage 9 |

For each decision, document the requirement, alternatives, selected approach, trade-offs, and evidence from testing. Don't add services only to demonstrate them.
