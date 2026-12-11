# Decision records

Each record explains one Microsoft-stack choice: the question, what the use case requires, the options, the decision, and its consequences. Records are how the build-along explains *why*, and how you decide what to change when adapting the sample.

| Record | Status |
|---|---|
| [Agent runtime](0001-agent-runtime.md) | Accepted |
| [Engagement state store](0002-engagement-state-store.md) | Accepted |
| [Model access](0003-model-access.md) | Accepted |
| [Documentation site](0004-documentation-site.md) | Accepted |
| [Review surface](0005-review-surface.md) | Verified |
| [Agent memory](0006-agent-memory.md) | Implemented; provider-specific verification noted in record |
| [Web app architecture](0007-web-app.md) | Verified |
| [Microsoft 365 work context](0008-work-context.md) | Proposed |

Status values:

- Proposed: under review; don't build on it yet.
- Accepted: agreed; may not be implemented yet.
- Verified: implemented and tested in the sample.
- Superseded: replaced by a later record, which is linked.

Decisions not yet recorded: telemetry and CRM data sources, Microsoft 365 actions beyond drafts (sending mail and scheduling), and evaluation approach. They will be added when the stage that needs them is designed.
