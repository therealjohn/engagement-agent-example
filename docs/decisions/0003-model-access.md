# Model access

Authenticate to the Foundry model with Microsoft Entra ID rather than distributing a model API key. The same client code works locally and in Azure; the caller identity changes.

- Locally, the code uses your signed-in identity (`az login`) through `DefaultAzureCredential`.
- When hosted, the code uses the hosted agent's own Entra agent identity.

Choose a model deployment that supports tool calling in your region. Set its deployment name through [configuration](../reference/configuration.md#foundry-settings) rather than editing the agent code. Keyless model access doesn't remove secrets from unrelated integrations such as the Work IQ OAuth client.

## Consequences

- Readers need access to use the model in the Foundry project. `azd` handles standard hosted deployment role assignments; it doesn't replace the deploying user's required permissions.
- The scaffold and the selected `azd` environment supply the project endpoint and model deployment (see [configuration](../reference/configuration.md#foundry-settings)).
