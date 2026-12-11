# Private data boundary

**Status:** Design requirements. The private data folder (`ENGAGEMENT_DATA_ROOT`) and its layout are defined in [configuration](reference/configuration.md), and a `.gitignore` exists as a secondary safeguard. No loader, storage provider, or automated checks are implemented yet.

The example must be usable with real private data while keeping its public repository safe to share. Public demonstration inputs and private testing inputs must be separate.

## Data locations

| Content | Intended location |
|---|---|
| Application code, infrastructure definitions, documentation, and configuration schemas | Repository |
| Synthetic fixtures created for public distribution | Repository |
| Real customer inputs and source-system exports | Private location outside the repository |
| Customer-specific configuration | Private location outside the repository |
| Foundry environment values managed by `azd` | Local `.azure/` directory, ignored by Git |
| Runtime state, memory, generated drafts, caches, and local logs from private runs | Private location outside the repository |
| Credentials and tokens | Identity-based authentication or an appropriate secret store, never committed files |

For local development, customer inputs and anything derived from them live outside the checkout, in the folder set by `ENGAGEMENT_DATA_ROOT` ([configuration](reference/configuration.md)). The application must not copy private inputs into the repository while loading or processing them, and must stop with an error if the folder isn't configured.

Stage 4 keeps accepted follow-ups in `ENGAGEMENT_DATA_ROOT/state/engagement.sqlite3`. This is customer-derived data and follows the same boundary as input files and generated plans. The hosted agent in stage 5 stores its data in an Azure storage account and is seeded only with the synthetic sample; don't load real customer data into it without the same review.

[Stage 6](build/06-add-memory.md) adds Foundry memory for instructions, preferences, lessons, and follow-up outcomes saved from conversations. Entries are customer-derived data and remain subject to your organization's policy, even though the store belongs to your Foundry project. The optional [external-memory guide](build/other-memory-services.md) switches to Empirical, a third-party service outside your Azure tenant. Use that path only with synthetic data unless the transfer is approved. See [0006: Agent memory](decisions/0006-agent-memory.md).

Private hosted storage will need equivalent isolation, access controls, retention, and deletion rules. Keeping local files outside the checkout does not determine where a hosted service stores data.

## Public and private execution paths

The planned public path uses synthetic fixtures without requiring access to internal customer systems.

The private path should use the same application contracts with separately configured inputs or adapters. Business-specific data should not require edits to checked-in code, prompts, tests, or documentation.

[Stage 3](build/03-use-private-data.md) walks through a local pilot with a separate data folder. It uses Inspector to enter records or converts approved exports locally without adding a live integration.

Before implementing an integration, define what data it reads, where processing occurs, what it persists, and what authority it has to change external systems.

## Derived data is private too

The boundary includes generated content and operational evidence, not only original inputs:

- Prompts, model responses, tool arguments, and tool results.
- Conversation history, memory, checkpoints, and engagement state.
- Email drafts, proposed meeting details, reports, and evaluation datasets.
- Logs, traces, screenshots, recordings, and error messages.
- Daily plan messages and replies in Teams. They stay in your Microsoft 365 tenant under its retention policies, but screenshots of them are private data too.

Do not enable content-level telemetry by default for private runs without an explicit decision about access, redaction, and retention. Use synthetic reproductions for public bug reports and test fixtures.

## Repository safeguards

External storage is the primary local boundary. Ignore rules and automated checks should be added as implementation introduces configuration and runtime files; they are secondary defenses.

Ignore rules do not protect files that are already tracked, prevent forced additions, or detect sensitive content embedded in documentation. Before publication, review tracked files, generated site content, and any repository history for private material.

Never use production exports as the source for public fixtures unless a separate, authorized data-release process establishes that they are safe to publish. Prefer deliberately synthetic data.

## Local separation is not a complete privacy guarantee

Sending private data to a model, tool, or hosted service is still data processing outside the local machine. Real-data testing must use approved services and permissions, with an explicit understanding of data handling.

Deployment guidance must document storage locations, telemetry behavior, retention, access, and cleanup. Documentation must not imply that deleting a local directory also deletes hosted state or telemetry.
