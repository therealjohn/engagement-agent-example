# Documentation map

This documentation has three connected paths. All of them describe the same example rather than separate implementations.

| Path | Purpose | Start with |
|---|---|---|
| Concepts | Persistent-agent patterns, independent of any product. | [Building persistent, always-on, and proactive agents](persistent-agents-guide.md) |
| Build along | Microsoft-stack choices, implemented in small stages you can run and check. | [Build-along overview](build/README.md), then [stage 1](build/01-set-up-workspace.md) |
| Reference | The sample's layout, configuration, and architecture, for adapting it. | [Reference](reference/README.md) |

Supporting pages:

- [Project definition](project-definition.md): the customer engagement scenario and its success criteria.
- [Private data boundary](private-data.md): how to use real data without it entering the repository.
- [Decision records](decisions/README.md): why each Microsoft technology was chosen, and what was considered instead.

## Current state

| Area | State |
|---|---|
| Conceptual guide | Complete |
| Decision records | Runtime, review surface, state store, model access, documentation site, agent memory, and web app |
| Build along | Stages 1 through 9 written; stage 9 (Microsoft 365 work context) is not yet tested end to end; the unnumbered polish guide is deferred |
| Optional memory provider | Empirical setup and switching in [Use another memory service](build/other-memory-services.md) |
| Sample code | Agent, web app, tests, infrastructure, and synthetic data through stage 9 |
| Documentation site | MkDocs (shadcn theme) configuration and publishing workflow added; not yet published |

## Writing conventions

Each page states whether it describes planned, implemented, or tested behavior. Reference pages describe only what the sample actually implements and label anything else as planned.

Use relative Markdown links so pages work on GitHub and on the published site. Add new pages to `mkdocs.yml`. GitHub Pages publishes only the `docs/` folder, never private data or runtime output.
