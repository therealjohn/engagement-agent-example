# Engagement Agent service

This Python service runs customer account reviews and tracks follow-ups. Run it locally with synthetic data before deploying it to Microsoft Foundry. Use the **repository root** for `azd` commands: that's where [`azure.yaml`](../../azure.yaml) points the service at `src/engagement-agent`.

## Run a sample review locally

You'll need the [Azure CLI and Azure Developer CLI (`azd`)](../../docs/build/01-set-up-workspace.md#prerequisites), the Microsoft Foundry extension for `azd`, Python 3.13, and a Foundry project with a chat model deployment that supports tool calling. The [workspace setup guide](../../docs/build/01-set-up-workspace.md) shows how to create or reuse a project and model. The local server calls your Foundry model, so model usage can incur charges. It doesn't require a hosted agent deployment, Teams, or Work IQ.

1. From the repository root, sign in and create a local `azd` environment. If `local-review` already exists, use `azd env select local-review` instead of creating it.

   ```powershell
   az login
   azd auth login
   azd extension install microsoft.foundry
   azd env new local-review
   ```

2. Create a fresh folder outside the repository for the sample data and review output. Choose a different name if the folder already exists.

   ```powershell
   $dataRoot = Join-Path $HOME "engagement-agent-sample"
   if (Test-Path -LiteralPath $dataRoot) {
       throw "Choose a new sample data folder to avoid overwriting existing data."
   }
   $inputs = New-Item -ItemType Directory -Path (Join-Path $dataRoot "inputs") -Force
   Copy-Item -Path "samples\data\*.json" -Destination $inputs.FullName
   ```

3. In the same terminal, set the project endpoint and **deployment name** from Foundry. Use the local storage backend and leave optional integrations unconfigured.

   ```powershell
   azd env set FOUNDRY_PROJECT_ENDPOINT "https://<account>.services.ai.azure.com/api/projects/<project>" -e local-review
   azd env set AZURE_AI_MODEL_DEPLOYMENT_NAME "<model-deployment-name>" -e local-review
   azd env set ENGAGEMENT_DATA_ROOT "$dataRoot" -e local-review
   azd env set ENGAGEMENT_STORAGE local -e local-review
   azd env set ENGAGEMENT_MEMORY none -e local-review
   azd ai agent run --no-client -e local-review
   ```

4. Once the server is listening, send a message from a second terminal at the repository root.

   ```powershell
   azd ai agent invoke --local --protocol responses -e local-review "Create the engagement review as of 2026-12-10."
   ```

   The sample uses fixed dates; use the date above to reproduce the walkthrough. The agent saves the plan to `output\plan-2026-12-10.md` under your data folder. To use Agent Inspector instead of the terminal, start the server without `--no-client`. Press `Ctrl+C` in the server terminal to stop it.

## Deploy to Foundry

Use a separate `azd` environment for hosting. Follow the [deployment guide](../../docs/build/05-deploy-to-foundry.md) to provision storage and deploy the agent, then the [Teams guide](../../docs/build/08-add-teams.md) to set up scheduled delivery. When a command asks for the `azd` service key, use `agent-framework-agent-basic-responses`; `engagement-agent` is the source directory name.

To run the Python tests from this directory without calling a model, use `uv run pytest -q`.
