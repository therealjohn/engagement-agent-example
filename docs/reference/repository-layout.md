# Repository layout

Start in `src/engagement-agent/` to change review or tool behavior, `src/web/` to change how people interact with the agent, and `infra/` to change what Azure provisions.

```text
persistent-agents/
  README.md                  Project entry point
  mkdocs.yml                 GitHub Pages site configuration (MkDocs, shadcn theme)
  requirements-docs.txt      Packages for building the documentation site
  .gitignore                 Secondary safeguard for local and generated files
  .github/workflows/docs.yml Builds and publishes docs/ to GitHub Pages
  docs/
    index.md                 Documentation home
    persistent-agents-guide.md   Persistent agent patterns
    project-definition.md    Customer engagement workflow
    private-data.md          Data handling for a customer pilot
    decisions/               Technology choices and trade-offs
    build/                   Build-along steps
    reference/               This section
  azure.yaml                 azd agent, web, and worker services, Foundry connections, and postdeploy hooks
  infra/                     Bicep for shared storage, the web app, and the Functions worker (steps 5, 7, and 13)
  scripts/grant-agent-storage.ps1
                             postdeploy hook: grants the agent identity storage roles (step 5)
  samples/data/              Synthetic accounts, signals, and commitments to copy into the private data folder
  src/engagement-agent/
    main.py                  Agent entry point, tools, and instructions (step 2)
    timer_tools.py           Customer check and pause tools (step 13)
    cards/approval.json      Teams Adaptive Card for delete requests (step 12)
    engagement/              Review rules and state store (steps 2, 4, and 5)
      memory.py              Memory interface and backends (step 6)
      runs.py                Run ledger, limits, and idempotency keys (step 11)
      approvals.py           Pending requests and delete executors (step 12)
      inbox.py               Shared owner lease and approval event publication (step 13)
    tests/                   Offline agent tests, including run and approval tests
    seed/                    Copy of samples/data that seeds the hosted agent's tables (step 5)
  src/web/
    api/                     Fastify API, Azure clients, and API tests (step 7)
      src/routes/actions.ts  Delete approval status and decisions (step 12)
      src/routes/inbox.ts    Event ingestion and owner controls (step 13)
    client/                  React and TypeScript browser app (step 7)
      src/display-card.tsx   Chat cards, including delete approval (step 12)
    worker/                  Node Azure Functions scheduler and inbox worker (step 13)
    Dockerfile               Builds and serves the client and API together (step 7)
```

The local database and generated plans live outside this tree, under [`ENGAGEMENT_DATA_ROOT`](configuration.md#private-data-folder). The hosted app uses Azure Storage instead.

## Ways to use this repository

- Follow along: start at [step 1](../build/01-set-up-workspace.md) and build each step yourself, comparing with the code in `src/` when stuck.
- Try or adapt the sample: follow the [local agent instructions](https://github.com/therealjohn/engagement-agent-example/tree/main/src/engagement-agent#readme) with synthetic data before deploying anything beyond the model.
- Learn the patterns only: read the [conceptual guide](../persistent-agents-guide.md).

## Publishing the documentation site

The workflow in `.github/workflows/docs.yml` builds `docs/` with `mkdocs build --strict` and deploys the result to GitHub Pages on pushes to `main`.

To enable it on your fork:

1. In the repository on GitHub, open **Settings** > **Pages**.
2. Under **Build and deployment**, set **Source** to **GitHub Actions**.
3. Push to `main`, or run the workflow manually from the **Actions** tab.

To preview locally:

```powershell
python -m pip install -r requirements-docs.txt
python -m mkdocs serve
```

Open `http://127.0.0.1:8000/engagement-agent-example/`. MkDocs serves the site under the path configured in `site_url`.
