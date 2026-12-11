# Stage 1: Set up your workspace

**Status:** Written; not yet tested end to end. Please report steps that differ from what you see.

## Goal

At the end of this stage you have:

- The repository cloned and the command-line tools signed in.
- A private data folder outside the repository for real customer data, agent state, and generated output.
- A Microsoft Foundry project with a model deployment you can call with your own Entra ID sign-in.

No application code runs yet. These steps are the same for the agent runtime chosen in [0001](../decisions/0001-agent-runtime.md).

## Prerequisites

- An Azure subscription where you can create a Foundry project and model deployment, or an existing project and deployment you're allowed to use.
- [Git](https://git-scm.com/downloads).
- [Azure CLI](https://learn.microsoft.com/cli/azure/install-azure-cli).
- [Azure Developer CLI (`azd`)](https://learn.microsoft.com/azure/developer/azure-developer-cli/install-azd), version 1.37.0 or later.

You'll set up Python in stage 2.

## Step 1: Clone the repository

```powershell
git clone https://github.com/<owner>/persistent-agents.git
cd persistent-agents
```

## Step 2: Create your private data folder

Create a folder **outside** the clone for real customer exports, the SQLite state file, generated drafts, and logs.

```powershell
$dataRoot = Join-Path $HOME "persistent-agents-data"
New-Item -ItemType Directory -Force -Path $dataRoot, "$dataRoot\inputs", "$dataRoot\state", "$dataRoot\output" | Out-Null
```

Bash:

```bash
DATA_ROOT="$HOME/persistent-agents-data"
mkdir -p "$DATA_ROOT/inputs" "$DATA_ROOT/state" "$DATA_ROOT/output"
```

Set `ENGAGEMENT_DATA_ROOT` so later stages can find it. To persist it for your user account in PowerShell:

```powershell
[Environment]::SetEnvironmentVariable("ENGAGEMENT_DATA_ROOT", $dataRoot, "User")
```

Open a new terminal afterward so the variable is loaded. In Bash, add `export ENGAGEMENT_DATA_ROOT="$HOME/persistent-agents-data"` to your shell profile.

Shell commands use this variable to find the folder. After scaffolding in [stage 2](02-run-daily-review.md#step-1-scaffold-the-agent-project), you'll also save the path in the selected `azd` environment so the local agent can find it.

See [configuration](../reference/configuration.md) for the full layout and the [private data boundary](../private-data.md) for what this separation does and doesn't protect.

## Step 3: Sign in

```powershell
az login
azd auth login
```

If you have more than one subscription, select the one you'll use:

```powershell
az account set --subscription "<subscription-id>"
```

## Step 4: Install the Foundry extension for `azd`

Later stages use it to run and deploy the agent.

```powershell
azd extension install microsoft.foundry
azd ext list
```

The list should include `microsoft.foundry`. If it's already installed, run `azd extension upgrade microsoft.foundry` instead.

## Step 5: Create a Foundry project and deploy a model

If you already have a Foundry project with a chat model that supports tool calling, reuse it. Otherwise:

1. Open [Microsoft Foundry](https://ai.azure.com/nextgen) and make sure the **New Foundry** toggle is on.
2. Create a project. Choose a region that supports hosted agents and routines; check [Quotas, limits, and regional support](https://learn.microsoft.com/azure/foundry/agents/concepts/limits-quotas-regions) first.
3. Deploy a general-purpose chat model that supports tool calling. Stage 2 covers the model choice for the sample.

Note the **model deployment name**, which can differ from the model name. In stage 2, you'll [scaffold the sample with `azd ai agent init`](https://learn.microsoft.com/azure/foundry/agents/how-to/init-agent-project), select your existing project, and use the deployment name to reuse your model. The scaffold and the local `azd` environment supply the Foundry settings. You don't need a separate settings file in the private data folder.

There are no manual role assignments in this stage. Your account needs access to use the model now. When you [provision and deploy the hosted agent with `azd`](https://learn.microsoft.com/azure/foundry/agents/how-to/deploy-hosted-agent), it handles the standard deployment role assignments, provided your account has the required deployment permissions.

## Check your work

1. The private folder is outside the clone. From the repository root this should print `False`:

    ```powershell
    $repo = (Resolve-Path (git rev-parse --show-toplevel)).Path
    $data = (Resolve-Path $env:ENGAGEMENT_DATA_ROOT).Path
    $data.StartsWith($repo, [StringComparison]::OrdinalIgnoreCase)
    ```

2. The model responds. In the Foundry portal, open the model deployment's playground and send a short message. A response confirms the deployment works and your account can use it. Stage 2 repeats this check from code with your Entra ID sign-in.

## Troubleshooting

| Problem | What to check |
|---|---|
| `azd extension install` can't find `microsoft.foundry` | Check your `azd` version against the [Foundry extension prerequisites](https://learn.microsoft.com/azure/foundry/agents/how-to/install-cli-foundry-extensions#prerequisites), then retry. |
| Region doesn't offer the model you want | Deploy a different model, or create the project in another supported region. |
| Authorization error in the model playground | Check that you're signed in to the right tenant and project. If you still can't use the model, ask the project administrator to check your access. |
| `ENGAGEMENT_DATA_ROOT` is empty | Open a new terminal after setting a user-level variable. If you use the terminal inside VS Code or another editor, restart the editor. To load it into the current terminal instead, run `$env:ENGAGEMENT_DATA_ROOT = [Environment]::GetEnvironmentVariable("ENGAGEMENT_DATA_ROOT", "User")`. |

## Costs and cleanup

A Foundry project has no standing charge of its own; model usage is billed per use. Check the pricing for the model you deploy.

To remove everything created in this stage, delete the resource group that contains the Foundry resource, and delete your private data folder. Deleting the folder doesn't delete anything stored in Azure.

## Next

Continue with [stage 2: Run a daily review on sample data](02-run-daily-review.md), which follows the [Agent runtime](../decisions/0001-agent-runtime.md) and [Review surface](../decisions/0005-review-surface.md) decisions.
