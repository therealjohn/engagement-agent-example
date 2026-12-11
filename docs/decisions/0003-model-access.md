# 0003: Model access

**Status:** Accepted (2026-12-10).

## Decision

The agent calls a model deployed in your Microsoft Foundry project, authenticating with Microsoft Entra ID. No API keys are used or stored.

- Locally, the code uses your signed-in identity (`az login`) through `DefaultAzureCredential`.
- When hosted, the code uses the hosted agent's own Entra agent identity.

The specific model is chosen when the first model-backed stage is built, based on regional availability, tool-calling support, and cost. Its deployment name is configuration, not code.

## Reasons

- Keyless access removes the most common way credentials end up in a repository.
- The same code path works locally and hosted; only the identity changes.

## Consequences

- Readers need access to use the model in the Foundry project. `azd` handles standard hosted deployment role assignments; it doesn't replace the deploying user's required permissions.
- The scaffold and the selected `azd` environment supply the project endpoint and model deployment (see [configuration](../reference/configuration.md#foundry-settings)).
