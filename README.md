# Persistent agents with Microsoft Foundry

A documentation and sample project for building persistent agents with Microsoft technologies and Microsoft Foundry.

The planned example is a customer engagement agent. It maintains priorities and commitments across runs, identifies useful engagement opportunities from signals, and helps move those opportunities through follow-up and review.

**Status:** Build-along stages 1 through 8 are written. Stage 7 adds the [web app](docs/build/07-add-web-app.md); stage 8 adds the tested Teams bot and weekday routine.

## Start here

| Your goal | Start with |
|---|---|
| Learn persistent-agent design | [Conceptual guide](docs/persistent-agents-guide.md) |
| Understand the example | [Project definition](docs/project-definition.md) |
| Build it step by step | [Build along](docs/build/README.md) |
| See why each Microsoft technology was chosen | [Decision records](docs/decisions/README.md) |
| Adapt the completed sample | [Reference](docs/reference/README.md) |
| Test with your own data | [Stage 3: Use your own data privately](docs/build/03-use-private-data.md) |

## Development approach

The Microsoft architecture is chosen one decision at a time. Each decision record states the requirement, the options considered, and the trade-offs. Each build-along stage produces something you can run and check before continuing.

| Decision | Status |
|---|---|
| Agent runtime: Foundry hosted agent with Microsoft Agent Framework (Python), run daily by a Foundry routine | [Accepted](docs/decisions/0001-agent-runtime.md) |
| Review surface: a personal Teams bot using the Activity protocol and a Foundry routine | [Verified](docs/decisions/0005-review-surface.md) |
| Engagement state: local files and SQLite; Azure Table and Blob Storage when hosted | [Accepted](docs/decisions/0002-engagement-state-store.md) |
| Model access: Foundry project deployment with Entra ID, no keys | [Accepted](docs/decisions/0003-model-access.md) |
| Documentation site: MkDocs (shadcn theme) on GitHub Pages | [Accepted](docs/decisions/0004-documentation-site.md) |
| Agent memory: Foundry memory in stage 6, with a swappable interface and optional Empirical adapter | [Implemented; verification details](docs/decisions/0006-agent-memory.md) |
| Web app: React and Fastify in one Azure Container App, sharing the agent's ledger | [Verified](docs/decisions/0007-web-app.md) |

Documentation distinguishes proposed, implemented, and tested behavior.

## Public example and private use

The public example will use synthetic data. Real customer data, credentials, local configuration, and runtime outputs must remain outside this repository. See the [private data boundary](docs/private-data.md), including limits on what local file separation protects.

## Documentation site

The `docs/` folder is published to GitHub Pages with MkDocs and the mkdocs-shadcn theme. To preview locally:

```powershell
python -m pip install -r requirements-docs.txt
python -m mkdocs serve
```

See [repository layout](docs/reference/repository-layout.md) for enabling Pages on your fork.

## License

[MIT](LICENSE)
