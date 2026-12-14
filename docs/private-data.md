# Use customer data in a pilot

Start with synthetic data. If you need to see whether the review rules fit your workflow, [run a pilot](build/03-use-private-data.md) with a few approved accounts. Use a separate input folder and include only fields the review needs.

## Where pilot data goes

| Component | What it receives or stores |
|---|---|
| Local agent | Keep inputs, SQLite state, and review plans in [`ENGAGEMENT_DATA_ROOT`](reference/configuration.md#private-data-folder), outside the repository. |
| Foundry model | A local run still sends prompts and relevant tool results to the model deployment. Use a deployment approved for that data. |
| Hosted agent and web app | Both use the deployment's Azure storage account. The sample starts with synthetic records; it doesn't upload your local pilot data automatically. |
| Optional memory and Work IQ | Memory entries go to the configured provider, which can be outside your Azure tenant. Work IQ uses delegated permissions; source excerpts saved as evidence then become part of the engagement data in Azure Storage. |
| Teams and observability | Review messages can include customer names and next actions. Traces can include inputs, tool results, and errors. Review access and retention before enabling either for a pilot. |

Use one owner per deployment. The sample doesn't isolate multiple users' records inside the same deployment. When the pilot ends, deleting your local folder won't remove data already stored in Azure, Teams, telemetry, or a memory service. Apply your retention policy in each service you enabled.
