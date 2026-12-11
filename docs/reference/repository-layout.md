# Repository layout

**Status:** Documentation layout and site configuration exist. Folders marked *planned* are created by the build-along stage that needs them.

```text
persistent-agents/
  README.md                  Project entry point
  mkdocs.yml                 GitHub Pages site configuration (MkDocs, shadcn theme)
  requirements-docs.txt      Packages for building the documentation site
  .gitignore                 Secondary safeguard for local and generated files
  .github/workflows/docs.yml Builds and publishes docs/ to GitHub Pages
  docs/
    README.md                Documentation home
    persistent-agents-guide.md   Concepts, independent of any product
    project-definition.md    The example scenario and its success criteria
    private-data.md          Rules for using real data outside the repository
    decisions/               Decision records for Microsoft-stack choices
    build/                   Build-along stages
    reference/               This section
  azure.yaml                 azd agent and web services, Foundry connection, and postdeploy hooks
  infra/                     Bicep for shared storage and the web app (stages 5 and 7)
  scripts/grant-agent-storage.ps1
                             postdeploy hook: grants the agent identity storage roles (stage 5)
  samples/data/              Synthetic accounts, signals, and commitments to copy into the private data folder
  src/agent-framework-agent-basic-responses/
    main.py                  Agent entry point, tools, and instructions (stage 2)
    engagement/              Data store and review rules (stage 2); follow-up store (stage 4);     Azure storage backend, azure_storage.py (stage 5); memory interface and backends, memory.py (stage 6)
        tests/                   Tests that run without a model or Azure (stage 2); memory tests, test_memory.py (stage 6)
    seed/                    Copy of samples/data that seeds the hosted agent's tables (stage 5)
  ENGAGEMENT_DATA_ROOT/state/engagement.sqlite3
                             Local follow-up ledger, outside the repository (stage 4)
  src/web/
    api/                     Fastify API, Azure clients, and API tests (stage 7)
    client/                  React and TypeScript browser app (stage 7)
    Dockerfile               Builds and serves the client and API together (stage 7)
```

Two kinds of data never appear here: real customer data and anything the agent produces from it. Those live in the private data folder described in [configuration](configuration.md).

## Ways to use this repository

- Follow along: start at [stage 1](../build/01-set-up-workspace.md) and build each stage yourself, comparing with the code in `src/` when stuck.
- Adapt the sample: clone it, complete stage 1 for your Azure setup, then copy `samples/data/` into your private data folder, edit it, or ask the agent to add your own customers.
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

Then open `http://127.0.0.1:8000`.
