# Stage 5: Deploy the agent to Foundry

**Status:** Guide written. Not yet deployed and tested end to end.

At the end of this stage, the agent from stage 4 runs as a hosted agent in your Foundry project. Its accounts, signals, commitments, and follow-ups live in Azure Table Storage, and its review plans live in Azure Blob Storage. azd creates the storage account, deploys the agent, and grants the agent's identity access to the storage. You check the result remotely with `azd ai agent invoke` and the Azure CLI.

You deploy from a new azd environment named `hosted`. Your local environment, `src-dev`, keeps using the private folder on your machine. Both environments use the same Foundry project and model deployment.

## Where the data lives

Foundry runs each hosted agent session in its own sandbox. Files in the session's `$HOME` survive turns and idle periods, but only within that session. A new conversation from Teams, a routine run, or a new agent version can start in a different session that can't see those files. Foundry also deletes a session after 30 days of inactivity. See [Hosted agents in Foundry Agent Service](https://learn.microsoft.com/azure/foundry/agents/concepts/hosted-agents).

The agent's ledger must outlive any session, so the hosted agent keeps it in a storage account:

| Data | Local (`src-dev`) | Hosted (`hosted`) |
|---|---|---|
| Accounts, signals, commitments | JSON under `ENGAGEMENT_DATA_ROOT\inputs` | Tables `accounts`, `signals`, `commitments` |
| Accepted follow-ups | SQLite under `ENGAGEMENT_DATA_ROOT\state` | Table `followups` |
| Review plans | Markdown under `ENGAGEMENT_DATA_ROOT\output` | Blob container `plans` |

`ENGAGEMENT_STORAGE=azure` selects the Azure backend. Without it, the agent uses the local files, so stage 2 to 4 keep working unchanged.

```mermaid
flowchart LR
    azd[azd provision / deploy] --> st[(Storage account<br>tables + plans)]
    azd --> agent[Hosted agent]
    hook[postdeploy hook] -->|grants roles| st
    agent -->|agent identity| st
    s1[Session A] --- agent
    s2[Session B or routine] --- agent
```

The first time the hosted agent reads empty tables, it copies the synthetic sample data from a `seed` folder deployed with the code. Only synthetic data is deployed. Keep the private data from stage 3 on your machine.

Each person who uses this sample deploys their own agent and storage account, so all data in one deployment belongs to one owner. See [decision 0002](../decisions/0002-engagement-state-store.md).

### How the agent gets access

Foundry gives each hosted agent its own Microsoft Entra identity when you deploy it. The identity starts with no permissions, and the agent's code receives tokens for this identity, not for the project's managed identity. Because the identity doesn't exist until deployment, the Bicep that creates the storage account can't grant it a role. A `postdeploy` hook in `azure.yaml` does that after each `azd deploy`. New versions of the agent keep the same identity, so the hook only changes something the first time. See [Manage hosted agents](https://learn.microsoft.com/azure/foundry/agents/how-to/manage-hosted-agent).

## Before you start

- Complete stage 4. From `src\agent-framework-agent-basic-responses`, `uv run pytest -q` passes.
- Your local azd environment `src-dev` works with `azd ai agent run`.
- You're signed in to both tools with the same account: `azd auth login` and `az login`. The hook uses the Azure CLI.
- You have **Owner** or **User Access Administrator** on the resource group that contains your Foundry project. azd needs it to create role assignments on the storage account.
- PowerShell 7 (`pwsh`) is installed. The hook runs in it.
- Start from the repository root.

## Step 1: Add the seed files to the agent folder

`azd deploy` uploads only the agent's service folder, `src\agent-framework-agent-basic-responses`. The sample data in `samples\data` is outside that folder, so copy it into a `seed` folder the deployment includes:

```powershell
New-Item -ItemType Directory -Force src\agent-framework-agent-basic-responses\seed
Copy-Item samples\data\*.json src\agent-framework-agent-basic-responses\seed\
Get-ChildItem src\agent-framework-agent-basic-responses\seed
```

The last command lists `accounts.json`, `commitments.json`, and `signals.json`. These files are synthetic, so commit them with the code. Never put real customer data in `seed`.

## Step 2: Add the storage packages

```powershell
cd src\agent-framework-agent-basic-responses
uv add azure-data-tables azure-storage-blob
```

`pyproject.toml` now lists both packages. The code authenticates with `DefaultAzureCredential` from `azure-identity`, which the agent already uses for the model.

Foundry builds the deployed code and installs its dependencies from `uv.lock`. The build can't reach a private or corporate package feed. Check which index the lock file uses:

```powershell
Select-String -Path uv.lock -Pattern 'registry = "([^"]+)"' | Select-Object -First 1 | ForEach-Object { $_.Matches[0].Groups[1].Value }
```

If the result is `https://pypi.org/simple`, go to step 3. Otherwise:

1. Open `pyproject.toml` and delete the `[[tool.uv.index]]` block, including its `url` and `default` lines.
2. Regenerate the lock file:

    ```powershell
    uv lock --default-index https://pypi.org/simple
    ```

3. Run the check again. It now prints `https://pypi.org/simple`.

If your organization requires a package feed on your machine, set it in your user-level uv configuration, not in the project. Stay in the service folder for steps 3 to 5.

## Step 3: Add the Azure storage backend

Create `engagement\azure_storage.py`:

```python
"""Azure Table and Blob storage for engagement data when the agent runs in Foundry.

Every hosted session reads and writes the same storage account, so data
survives new sessions, new agent versions, and routine runs.
"""

import os
from dataclasses import MISSING, asdict, fields
from functools import lru_cache
from pathlib import Path

from azure.core.exceptions import ResourceNotFoundError
from azure.data.tables import TableServiceClient, UpdateMode
from azure.identity import DefaultAzureCredential
from azure.storage.blob import BlobServiceClient, ContentSettings

from . import store
from .state import FollowUp, _now

# One deployment has one owner, so all rows share a partition. Tables are named
# after store.FILES (accounts, signals, commitments) plus followups.
PARTITION = "default"
FOLLOW_UPS_TABLE = "followups"
PLANS_CONTAINER = "plans"


def check_config() -> None:
    for name in ("ENGAGEMENT_TABLE_ENDPOINT", "ENGAGEMENT_BLOB_ENDPOINT"):
        if not os.environ.get(name):
            raise store.DataError(f"{name} is not set. See stage 5.")


@lru_cache
def _credential() -> DefaultAzureCredential:
    return DefaultAzureCredential()


@lru_cache
def table_service():
    return TableServiceClient(os.environ["ENGAGEMENT_TABLE_ENDPOINT"], credential=_credential())


@lru_cache
def blob_service():
    return BlobServiceClient(os.environ["ENGAGEMENT_BLOB_ENDPOINT"], credential=_credential())


def _to_entity(record) -> dict:
    entity = {"PartitionKey": PARTITION, "RowKey": record.id}
    entity.update({key: value for key, value in asdict(record).items() if value is not None})
    return entity


def _from_entity(record_type, entity):
    # Tables don't store None, so a missing property without a default reads as None.
    return record_type(
        **{
            field.name: entity.get(field.name)
            for field in fields(record_type)
            if field.name in entity or field.default is MISSING
        }
    )


def _list(name: str, record_type) -> list:
    table = table_service().get_table_client(name)
    entities = table.query_entities("PartitionKey eq @pk", parameters={"pk": PARTITION})
    return sorted((_from_entity(record_type, entity) for entity in entities), key=lambda r: r.id)


def _upsert(data: store.EngagementData) -> None:
    for name in store.FILES:
        table = table_service().get_table_client(name)
        for record in getattr(data, name):
            table.upsert_entity(_to_entity(record), mode=UpdateMode.REPLACE)


def _seed() -> store.EngagementData | None:
    """Copy the seed JSON into the tables the first time the agent runs."""
    value = os.environ.get("ENGAGEMENT_SEED_DIR")
    if not value:
        return None
    folder = Path(value)
    if not folder.is_absolute():
        folder = Path(__file__).resolve().parents[1] / folder
    if not folder.is_dir():
        raise store.DataError(f"ENGAGEMENT_SEED_DIR ({folder}) does not exist.")
    data = store.read_json_folder(folder)
    store.validate(data)
    _upsert(data)
    return data


def load() -> store.EngagementData:
    loaded = {name: _list(name, record_type) for name, record_type in store.FILES.items()}
    if not loaded["accounts"]:
        seeded = _seed()
        if seeded is not None:
            return seeded
    return store.EngagementData(**loaded)


def save(data: store.EngagementData) -> None:
    _upsert(data)


class TableFollowUpStore:
    """Azure Table implementation of the follow-up storage interface."""

    def __init__(self):
        self.table = table_service().get_table_client(FOLLOW_UPS_TABLE)

    def list_open(self) -> list[FollowUp]:
        entities = self.table.query_entities(
            "PartitionKey eq @pk and status eq @status",
            parameters={"pk": PARTITION, "status": "open"},
        )
        items = [_from_entity(FollowUp, entity) for entity in entities]
        return sorted(items, key=lambda item: (item.due, item.id))

    def add(
        self, follow_up_id: str, account_id: str, description: str, owner: str, due: str
    ) -> FollowUp:
        saved = FollowUp(follow_up_id, account_id, description, owner, due, "open", _now(), None)
        self.table.create_entity(_to_entity(saved))
        return saved

    def complete(self, follow_up_id: str) -> FollowUp | None:
        try:
            entity = self.table.get_entity(PARTITION, follow_up_id)
        except ResourceNotFoundError:
            return None
        saved = _from_entity(FollowUp, entity)
        if saved.status == "open":
            saved.status = "done"
            saved.completed_at = _now()
            self.table.upsert_entity(_to_entity(saved), mode=UpdateMode.REPLACE)
        return saved


def write_plan(markdown: str, name: str) -> str:
    blob = blob_service().get_blob_client(PLANS_CONTAINER, name)
    blob.upload_blob(
        markdown.encode("utf-8"),
        overwrite=True,
        content_settings=ContentSettings(content_type="text/markdown; charset=utf-8"),
    )
    return blob.url
```

How it works:

- Each record type has its own table. `RowKey` is the record's `id`, and every row uses the partition `default`, because one deployment has one owner.
- `load` reads all three tables. When `accounts` is empty and `ENGAGEMENT_SEED_DIR` is set, it copies the seed JSON into the tables and returns it. A relative seed path is resolved against the service folder, so `seed` means the folder from step 1 wherever the code runs.
- `save` upserts every record. The agent's tools only add and update records, so nothing is deleted.
- Azure Tables don't store `None` values. `_to_entity` leaves them out, and `_from_entity` reads a missing property as `None` or the field's default.
- `TableFollowUpStore` implements the same `FollowUpStore` interface as `SQLiteFollowUpStore` from stage 4, so the review logic doesn't change.
- `write_plan` uploads `plan-YYYY-MM-DD.md` to the `plans` container, replacing an earlier plan for the same date, and returns the blob's URL.
- `DefaultAzureCredential` uses the agent's identity when the code runs in Foundry, and your `az login` account when you run it locally.

## Step 4: Select the backend

Four small edits route storage calls to the backend that `ENGAGEMENT_STORAGE` selects.

### `engagement\store.py`

1. Add two functions above `data_root`:

    ```python
    def using_azure() -> bool:
        return os.environ.get("ENGAGEMENT_STORAGE", "local").lower() == "azure"


    def check_config() -> None:
        """Fail at startup if the selected storage backend is not configured."""
        if using_azure():
            from . import azure_storage

            azure_storage.check_config()
        else:
            data_root()
    ```

2. Replace the existing `load` function with these two functions. `read_json_folder` is the old JSON parsing, which seeding now reuses:

    ```python
    def read_json_folder(folder: Path) -> EngagementData:
        loaded = {}
        for name, record_type in FILES.items():
            path = folder / f"{name}.json"
            if not path.exists():
                loaded[name] = []
                continue
            try:
                rows = json.loads(path.read_text(encoding="utf-8"))
            except json.JSONDecodeError as error:
                raise DataError(f"{path.name} is not valid JSON: {error}") from None
            if not isinstance(rows, list):
                raise DataError(f"{path.name} must contain a JSON list.")
            records = []
            for index, row in enumerate(rows):
                try:
                    records.append(record_type(**row))
                except TypeError as error:
                    raise DataError(f"{path.name} item {index}: {error}") from None
            loaded[name] = records
        return EngagementData(**loaded)


    def load() -> EngagementData:
        if using_azure():
            from . import azure_storage

            data = azure_storage.load()
        else:
            data = read_json_folder(inputs_dir())
        validate(data)
        return data
    ```

3. In `save`, add the Azure branch after `validate(data)`:

    ```python
    def save(data: EngagementData) -> None:
        validate(data)
        if using_azure():
            from . import azure_storage

            azure_storage.save(data)
            return
        folder = inputs_dir()
        # The rest of the function is unchanged.
    ```

The imports of `azure_storage` are inside the functions so local runs don't load the Azure packages, and to avoid a circular import.

### `engagement\state.py`

Replace `get_store` at the end of the file. It no longer takes the data folder, because the hosted backend doesn't have one:

```python
def get_store() -> FollowUpStore:
    """Select the backend without exposing storage details to review logic."""
    from . import store

    if store.using_azure():
        from .azure_storage import TableFollowUpStore

        return TableFollowUpStore()
    return SQLiteFollowUpStore(store.data_root() / "state" / "engagement.sqlite3")
```

### `engagement\review.py`

1. Add `using_azure` to the import from `.store`:

    ```python
    from .store import DataError, EngagementData, data_root, parse_date, using_azure
    ```

2. Replace `write_plan` at the end of the file:

    ```python
    def write_plan(markdown: str, as_of: date) -> Path | str:
        """Save the plan and return where it went: a local path or a blob URL."""
        name = f"plan-{as_of.isoformat()}.md"
        if using_azure():
            from . import azure_storage

            return azure_storage.write_plan(markdown, name)
        folder = data_root() / "output"
        folder.mkdir(parents=True, exist_ok=True)
        path = folder / name
        path.write_text(markdown, encoding="utf-8")
        return path
    ```

### `main.py`

1. Replace each `state.get_store(store.data_root())` with `state.get_store()`. There are four: in `list_follow_ups`, `add_follow_up`, `complete_follow_up`, and `get_review_worklist`.
2. In `main()`, replace `store.data_root()` with `store.check_config()`. The agent still fails at startup when its storage isn't configured, but now checks the settings for the selected backend.

## Step 5: Test the Azure backend

The tests replace the Azure clients with small in-memory fakes, so they run without Azure. Create `tests\test_azure_storage.py`:

```python
import json
import shutil
from datetime import date
from pathlib import Path

import pytest
from azure.core.exceptions import ResourceExistsError, ResourceNotFoundError

from engagement import azure_storage, review, state, store

SAMPLE_DATA = Path(__file__).resolve().parents[3] / "samples" / "data"


class FakeTable:
    def __init__(self):
        self.rows = {}

    def query_entities(self, query_filter, parameters):
        clauses = [clause.split(" eq @") for clause in query_filter.split(" and ")]
        fields = {"pk": "PartitionKey"}
        for field, parameter in clauses:
            fields[parameter] = field
        return [
            dict(row)
            for row in self.rows.values()
            if all(row.get(fields[name]) == value for name, value in parameters.items())
        ]

    def upsert_entity(self, entity, mode):
        self.rows[(entity["PartitionKey"], entity["RowKey"])] = dict(entity)

    def create_entity(self, entity):
        key = (entity["PartitionKey"], entity["RowKey"])
        if key in self.rows:
            raise ResourceExistsError("exists")
        self.rows[key] = dict(entity)

    def get_entity(self, partition_key, row_key):
        try:
            return dict(self.rows[(partition_key, row_key)])
        except KeyError:
            raise ResourceNotFoundError("missing") from None


class FakeTableService:
    def __init__(self):
        self.tables = {}

    def get_table_client(self, name):
        return self.tables.setdefault(name, FakeTable())


class FakeBlob:
    def __init__(self, blobs, name):
        self.blobs, self.name = blobs, name
        self.url = f"https://example.blob.core.windows.net/plans/{name}"

    def upload_blob(self, data, overwrite, content_settings):
        self.blobs[self.name] = data.decode("utf-8")


class FakeBlobService:
    def __init__(self):
        self.blobs = {}

    def get_blob_client(self, container, name):
        return FakeBlob(self.blobs, name)


@pytest.fixture
def azure(tmp_path, monkeypatch):
    seed = tmp_path / "seed"
    shutil.copytree(SAMPLE_DATA, seed)
    tables, blobs = FakeTableService(), FakeBlobService()
    monkeypatch.setenv("ENGAGEMENT_STORAGE", "azure")
    monkeypatch.setenv("ENGAGEMENT_SEED_DIR", str(seed))
    monkeypatch.delenv("ENGAGEMENT_DATA_ROOT", raising=False)
    monkeypatch.setattr(azure_storage, "table_service", lambda: tables)
    monkeypatch.setattr(azure_storage, "blob_service", lambda: blobs)
    return tables, blobs


def test_first_load_seeds_the_tables(azure):
    tables, _ = azure
    expected = json.loads((SAMPLE_DATA / "accounts.json").read_text(encoding="utf-8"))

    data = store.load()

    assert sorted(a.id for a in data.accounts) == sorted(row["id"] for row in expected)
    assert len(tables.tables["accounts"].rows) == len(expected)


def test_saved_records_survive_a_new_load_without_the_seed(azure, monkeypatch):
    data = store.load()
    data.accounts[0].next_engagement = None
    data.accounts[0].goal = "Changed goal"
    store.save(data)
    monkeypatch.delenv("ENGAGEMENT_SEED_DIR")

    reloaded = store.load()

    account = next(a for a in reloaded.accounts if a.id == data.accounts[0].id)
    assert account.goal == "Changed goal"
    assert account.next_engagement is None


def test_follow_ups_are_stored_in_the_table(azure):
    first = state.get_store()
    first.add("fup-2", "acct-1", "Second", "Sam", "2026-12-21")
    first.add("fup-1", "acct-1", "First", "Sam", "2026-12-20")

    second = state.get_store()

    assert [item.id for item in second.list_open()] == ["fup-1", "fup-2"]
    completed = second.complete("fup-1")
    assert completed.status == "done" and completed.completed_at
    assert [item.id for item in second.list_open()] == ["fup-2"]
    assert second.complete("fup-missing") is None


def test_plan_is_written_to_the_plans_container(azure):
    _, blobs = azure

    location = review.write_plan("# Plan\n", date(2026, 12, 10))

    assert location.endswith("/plans/plan-2026-12-10.md")
    assert blobs.blobs == {"plan-2026-12-10.md": "# Plan\n"}


def test_missing_endpoints_fail_the_startup_check(azure, monkeypatch):
    monkeypatch.delenv("ENGAGEMENT_TABLE_ENDPOINT", raising=False)

    with pytest.raises(store.DataError, match="ENGAGEMENT_TABLE_ENDPOINT"):
        store.check_config()
```

Run all tests, then return to the repository root:

```powershell
uv run pytest -q
cd ..\..
```

All tests pass, including the five new ones. The stage 2 to 4 tests still pass because they don't set `ENGAGEMENT_STORAGE`.

## Step 6: Put the Foundry infrastructure on disk

So far azd has managed the Foundry project from `azure.yaml` alone (`infra.provider: microsoft.foundry`). To add a storage account, you need the Bicep that azd uses. From the repository root, run:

```powershell
azd ai agent init --infra
```

Because `azure.yaml` already declares the agent and the Foundry project, the command skips the scaffolding prompts and only writes the infrastructure. It creates an `infra` folder:

```text
infra/
  main.bicep
  main.parameters.json
  modules/
    foundry-project.bicep
    foundry-project-identity.bicep
    monitoring.bicep
    ...
```

It doesn't change `azure.yaml`. From now on, `azd provision` reads the Foundry layer from `infra\`. `main.bicep` refers to your existing Foundry account and project; it doesn't create new ones. Commit the `infra` folder. It contains no secrets: the values come from the azd environment through `${...}` placeholders in `main.parameters.json`.

## Step 7: Add the storage account to the infrastructure

### Create the storage module

Create `infra\modules\engagement-storage.bicep`:

```bicep
// Durable engagement data for the hosted agent: four tables and a plans container.
// Hosted sessions are temporary, so everything that must outlive a session lives here.

param location string
param tags object = {}
param resourceToken string

@description('Object ID of the person running azd. Gets data access for inspection and local runs. Empty to skip.')
param principalId string = ''

var tableNames = ['accounts', 'signals', 'commitments', 'followups']
var tableDataContributor = '0a9a7e1f-b9d0-4cc4-a60d-0319b160aaa3'
var blobDataContributor = 'ba92f5b4-2d11-453d-a403-e96b0029c9fe'

resource storage 'Microsoft.Storage/storageAccounts@2023-05-01' = {
  name: 'steng${resourceToken}'
  location: location
  tags: tags
  kind: 'StorageV2'
  sku: { name: 'Standard_LRS' }
  properties: {
    allowSharedKeyAccess: false
    allowBlobPublicAccess: false
    minimumTlsVersion: 'TLS1_2'
    supportsHttpsTrafficOnly: true
  }
}

resource tableService 'Microsoft.Storage/storageAccounts/tableServices@2023-05-01' = {
  parent: storage
  name: 'default'
}

resource tables 'Microsoft.Storage/storageAccounts/tableServices/tables@2023-05-01' = [
  for name in tableNames: {
    parent: tableService
    name: name
  }
]

resource blobService 'Microsoft.Storage/storageAccounts/blobServices@2023-05-01' = {
  parent: storage
  name: 'default'
}

resource plans 'Microsoft.Storage/storageAccounts/blobServices/containers@2023-05-01' = {
  parent: blobService
  name: 'plans'
}

resource userTableAccess 'Microsoft.Authorization/roleAssignments@2022-04-01' = if (!empty(principalId)) {
  scope: storage
  name: guid(storage.id, principalId, tableDataContributor)
  properties: {
    principalId: principalId
    principalType: 'User'
    roleDefinitionId: subscriptionResourceId('Microsoft.Authorization/roleDefinitions', tableDataContributor)
  }
}

resource userBlobAccess 'Microsoft.Authorization/roleAssignments@2022-04-01' = if (!empty(principalId)) {
  scope: storage
  name: guid(storage.id, principalId, blobDataContributor)
  properties: {
    principalId: principalId
    principalType: 'User'
    roleDefinitionId: subscriptionResourceId('Microsoft.Authorization/roleDefinitions', blobDataContributor)
  }
}

output name string = storage.name
output id string = storage.id
output tableEndpoint string = storage.properties.primaryEndpoints.table
output blobEndpoint string = storage.properties.primaryEndpoints.blob
```

The account disables shared-key access, so every caller signs in with Microsoft Entra ID. The two role assignments give **you** read and write access to the data, so you can inspect it and run the agent locally against it in step 10. The agent's own access comes from the hook in step 8.

### Wire it into `main.bicep`

Open `infra\main.bicep`.

1. Below the line `param tags object = {}`, add a parameter:

    ```bicep
    param environmentName string
    ```

2. Above the line `output AZURE_AI_PROJECT_ID string = projectResourceId`, add the module and its outputs:

    ```bicep
    module engagementStorage 'modules/engagement-storage.bicep' = {
      name: 'engagement-storage'
      scope: resourceGroup(projectSubscriptionId, projectResourceGroupName)
      params: {
        location: location
        tags: tags
        resourceToken: uniqueString(projectResourceId, environmentName)
        principalId: deployer().objectId
      }
    }

    output engagementStorageAccount string = engagementStorage.outputs.name
    output engagementStorageAccountId string = engagementStorage.outputs.id
    output engagementTableEndpoint string = engagementStorage.outputs.tableEndpoint
    output engagementBlobEndpoint string = engagementStorage.outputs.blobEndpoint
    ```

The storage account goes in the Foundry project's resource group. Its name includes a hash of the project and the azd environment name, so each azd environment gets its own account. `deployer().objectId` is the object ID of whoever runs `azd provision`, which gets the two role assignments. azd saves every output to the azd environment, which is how the agent and the hook find the account.

These output names are camelCase on purpose. Azure Resource Manager returns output names in camelCase, so `ENGAGEMENT_TABLE_ENDPOINT` would come back as `engagemenT_TABLE_ENDPOINT`. The `microsoft.foundry` provider restores the casing only for its own outputs, such as `FOUNDRY_PROJECT_ENDPOINT`, and azd variable names are case-sensitive. A name that is already camelCase comes back unchanged. Step 8 maps these outputs to the `ENGAGEMENT_*` variables the agent reads.

### Pass the parameter

Open `infra\main.parameters.json` and add an entry inside `parameters`:

```json
    "environmentName": {
      "value": "${AZURE_ENV_NAME}"
    },
```

### Check the Bicep

```powershell
az bicep build --file infra\main.bicep --stdout | Out-Null
```

The command finishes without errors. Warnings from the generated `monitoring.bicep` are expected.

## Step 8: Grant the agent access after each deployment

Create `scripts\grant-agent-storage.ps1` at the repository root:

```powershell
# azd postdeploy hook: let the deployed agent's identity read and write engagement storage.
# Foundry creates the agent identity at deploy time, so Bicep can't grant these roles during provision.
$ErrorActionPreference = 'Stop'

$storageId = $env:engagementStorageAccountId
if (-not $storageId) {
    Write-Host 'engagementStorageAccountId is not set; run azd provision first. Skipping.'
    exit 0
}

$agentName = Get-ChildItem env: |
    Where-Object { $_.Name -match '^AGENT_.+_NAME$' } |
    Select-Object -First 1 -ExpandProperty Value
if (-not $agentName) { $agentName = 'persistent-agent-example' }

$url = "$($env:FOUNDRY_PROJECT_ENDPOINT)/agents/$($agentName)?api-version=v1"
$principalId = $null
foreach ($attempt in 1..6) {
    $principalId = az rest --method GET --url $url --resource https://ai.azure.com `
        --query instance_identity.principal_id --output tsv 2>$null
    if ($LASTEXITCODE -eq 0 -and $principalId) { break }
    Write-Host "Waiting for the identity of agent $agentName..."
    Start-Sleep -Seconds 10
}
if (-not $principalId) { throw "Could not read the identity of agent $agentName from $url." }

$roles = 'Storage Table Data Contributor', 'Storage Blob Data Contributor'
foreach ($role in $roles) {
    $existing = az role assignment list --scope $storageId `
        --query "[?principalId=='$principalId' && roleDefinitionName=='$role'] | [0].id" --output tsv
    if ($existing) {
        Write-Host "Agent $agentName already has $role."
        continue
    }
    az role assignment create --assignee-object-id $principalId --assignee-principal-type ServicePrincipal `
        --role $role --scope $storageId --output none
    if ($LASTEXITCODE -ne 0) { throw "Could not assign $role. You need Owner or User Access Administrator on the resource group." }
    Write-Host "Granted $role to agent $agentName ($principalId)."
}
```

The script reads the agent's identity from the Foundry project, then assigns **Storage Table Data Contributor** and **Storage Blob Data Contributor** on the storage account only. It skips roles the identity already has, so every deployment can run it. It passes the object ID and principal type directly, as Microsoft recommends for agent identities, to avoid a Microsoft Graph lookup.

Now open `azure.yaml` at the repository root and make two changes.

1. Add a top-level `hooks` section, at the same level as `services`:

    ```yaml
    hooks:
        postdeploy:
            shell: pwsh
            run: scripts/grant-agent-storage.ps1
    ```

2. Add four lines to the `env` map of the `agent-framework-agent-basic-responses` service:

    ```yaml
            env:
                AZURE_AI_MODEL_DEPLOYMENT_NAME: ${AZURE_AI_MODEL_DEPLOYMENT_NAME}
                PYTHONNOUSERSITE: "1"
                ENGAGEMENT_STORAGE: ${ENGAGEMENT_STORAGE}
                ENGAGEMENT_TABLE_ENDPOINT: ${engagementTableEndpoint}
                ENGAGEMENT_BLOB_ENDPOINT: ${engagementBlobEndpoint}
                ENGAGEMENT_SEED_DIR: ${ENGAGEMENT_SEED_DIR}
    ```

A hosted agent receives only the variables in this map. azd fills each `${...}` value from the selected azd environment when it deploys. You set `ENGAGEMENT_STORAGE` and `ENGAGEMENT_SEED_DIR` in the `hosted` environment in step 9, and `azd provision` sets `engagementTableEndpoint` and `engagementBlobEndpoint` in step 10. In `src-dev`, `ENGAGEMENT_STORAGE` isn't set, so local runs keep using your private folder. Don't add `FOUNDRY_PROJECT_ENDPOINT` or other `FOUNDRY_*` or `AGENT_*` variables; Foundry injects those into the container.

## Step 9: Create the hosted azd environment

The new environment needs the same Foundry values as `src-dev`. Some values, such as `AI_PROJECT_DEPLOYMENT_BINDINGS`, hold escaped JSON that `azd env set` would change, so copy the lines from the `src-dev` environment file instead. From the repository root:

```powershell
$source = "src-dev"
azd env new hosted `
    --subscription (azd env get-value AZURE_SUBSCRIPTION_ID -e $source) `
    --location (azd env get-value AZURE_LOCATION -e $source)

Get-Content ".azure\$source\.env" |
    Where-Object { $_ -notmatch '^(AZURE_ENV_NAME|AZURE_SUBSCRIPTION_ID|AZURE_LOCATION|ENGAGEMENT_[A-Z_]+|AGENT_[A-Z0-9_]+)=' } |
    Add-Content ".azure\hosted\.env"

azd env set ENGAGEMENT_STORAGE azure
azd env set ENGAGEMENT_SEED_DIR seed
```

`azd env new` creates `.azure\hosted\` and makes `hosted` the default environment. The filter skips the values `azd env new` already wrote, your local `ENGAGEMENT_DATA_ROOT`, and any `AGENT_*` values, which `azd deploy` writes. `ENGAGEMENT_SEED_DIR` points at the `seed` folder from step 1; a relative path is resolved against the service folder. The `.azure` folder is ignored by Git.

Check the environment:

```powershell
azd env list
azd env get-value ENGAGEMENT_STORAGE
azd env get-value FOUNDRY_PROJECT_ENDPOINT
```

`hosted` is marked as the default, `ENGAGEMENT_STORAGE` is `azure`, and the project endpoint is the same as in `src-dev`.

To work locally with your private data again, run `azd env select src-dev`. Every `azd` command in the rest of this stage uses `hosted`.

## Step 10: Create the storage and try it locally

Create the storage account:

```powershell
azd provision
```

azd deploys `infra\main.bicep`. Your existing Foundry project and model deployment are unchanged, and the storage account, its four tables, the `plans` container, and your two role assignments are added. Check the outputs:

```powershell
azd env get-value engagementStorageAccount
azd env get-value engagementTableEndpoint
```

The account name starts with `steng`, and the endpoint ends with `.table.core.windows.net/`.

Before deploying, run the agent on your machine against the new storage. This checks the storage code with your own access, and seeds the tables:

```powershell
azd ai agent run
```

In Inspector, ask `Create the engagement review as of 2026-12-10.` The reply includes the plan and its location, `https://<account>.blob.core.windows.net/plans/plan-2026-12-10.md`. If you get an authorization error, your role assignments are still propagating; wait a few minutes and ask again. Stop the agent with `Ctrl+C`.

Check that the tables were seeded:

```powershell
$account = azd env get-value engagementStorageAccount
az storage entity query --account-name $account --table-name accounts --auth-mode login --query "items[].RowKey" --output tsv
```

The list shows the sample account IDs, such as `acct-adventure-works`.

## Step 11: Deploy

```powershell
azd deploy
```

azd packages the service folder, Foundry builds it and creates a new agent version, and then the `postdeploy` hook runs. Its output ends with:

```text
Granted Storage Table Data Contributor to agent persistent-agent-example (<object-id>).
Granted Storage Blob Data Contributor to agent persistent-agent-example (<object-id>).
```

On later deployments it says the agent already has each role. Check the agent:

```powershell
azd ai agent show
```

The status is `active`. Next time, `azd up` runs both `azd provision` and `azd deploy`, including the hook.

## Check your work

Each `azd ai agent invoke` call runs on the deployed agent and uses the model, which incurs a small charge. azd reuses the session and conversation from the previous call unless you pass `--new-session` or `--new-conversation`.

Role assignments can take a few minutes to apply. If the first reply mentions `AuthorizationPermissionMismatch` or `403`, wait and try again.

1. Run the review in a new session:

    ```powershell
    azd ai agent invoke --new-session "Create the engagement review as of 2026-12-10."
    ```

    The reply contains the plan for the sample accounts and the blob URL where it was saved. The first call after a deployment can take longer while the session starts.

2. Check the plan in Blob Storage:

    ```powershell
    $account = azd env get-value engagementStorageAccount
    az storage blob list --account-name $account --container-name plans --auth-mode login --query "[].name" --output tsv
    ```

    The list contains `plan-2026-12-10.md`.

3. Record a follow-up:

    ```powershell
    azd ai agent invoke "Record this agreed follow-up for account acct-adventure-works: send the usage summary. Owner: Sam Rivera. Due: 2026-12-11."
    ```

    The reply includes a follow-up ID that starts with `fup-`. Note it.

4. Ask about follow-ups from a **new session**:

    ```powershell
    azd ai agent invoke --new-session "What follow-ups are open?"
    ```

    The new session has a new sandbox and no chat history, so the agent can only find the follow-up in Table Storage. The reply lists the follow-up from step 3. This is the behavior a routine or a new Teams conversation relies on.

5. See the row in the table:

    ```powershell
    az storage entity query --account-name $account --table-name followups --auth-mode login --query "items[].{id:RowKey, status:status, due:due}" --output table
    ```

6. Complete the follow-up, then check from another new session:

    ```powershell
    azd ai agent invoke "Mark follow-up <follow-up-id> as done. Sam sent the usage summary."
    azd ai agent invoke --new-session "What follow-ups are open?"
    ```

    Replace `<follow-up-id>` with the ID from step 3. The first reply confirms the follow-up is done. The second says there are no open follow-ups.

## Troubleshooting

| Problem | Fix |
|---|---|
| `azd ai agent init --infra` asks scaffolding questions | Run it from the repository root, where `azure.yaml` is. |
| `azd provision` fails with `AuthorizationFailed` on `roleAssignments` | You need Owner or User Access Administrator on the resource group. Ask an administrator, or remove the two role assignments from the module and get data access another way. |
| `azd deploy` fails while installing dependencies | The build can't reach the package index in `uv.lock`. Complete the index check in step 2. |
| The hook says `Could not read the identity of agent ...` | The agent name differs from `persistent-agent-example`, or `az` is signed in to another tenant. Check `azd ai agent show` and `az account show`, then rerun the hook with `azd hooks run postdeploy`. |
| The hook says `Could not assign ...` | Same permission requirement as provisioning. After it's fixed, run `azd hooks run postdeploy`. |
| Replies mention `AuthorizationPermissionMismatch` or `403` | Role assignments take up to about 10 minutes to apply. Wait and try again. If it persists, check the assignments with `az role assignment list --scope (azd env get-value engagementStorageAccountId) --output table`. |
| `KeyBasedAuthenticationNotPermitted` in Azure CLI or Storage Explorer | The account disables shared keys by design. Use `--auth-mode login` or sign in with Microsoft Entra ID. |
| `azd env get-value engagementTableEndpoint` is empty, but `azd env get-values` shows `engagemenT_TABLE_ENDPOINT` | The outputs in `infra\main.bicep` use upper-case names. Rename them to the camelCase names from step 7 and run `azd provision` again. |
| The reply says `ENGAGEMENT_TABLE_ENDPOINT is not set` | Run `azd provision` in `hosted`, check the `env` lines from step 8, and run `azd deploy` again. Test with `--new-session`, because an existing session keeps its version. |
| The review finds no accounts | `seed/` wasn't deployed, or `ENGAGEMENT_SEED_DIR` isn't set. Check `azd env get-value ENGAGEMENT_SEED_DIR` (it should be `seed`) and the `env` line from step 8, then redeploy. Seeding runs only while the `accounts` table is empty. |
| Local runs in `src-dev` say `ENGAGEMENT_TABLE_ENDPOINT is not set` | `ENGAGEMENT_STORAGE` is set in `src-dev`. Remove it with `azd env set ENGAGEMENT_STORAGE local -e src-dev`. |
| Any other failure | Stream the agent's logs with `azd ai agent monitor` while you invoke it again in another terminal. Run `azd ai agent doctor` to check the configuration. |

## Costs and cleanup

The agent version doesn't cost anything while no session is running. Sessions use compute while they're active and are suspended after the idle timeout (15 minutes by default). Each invoke uses the model deployment from stage 1. A Standard LRS storage account with this little data costs a few cents a month; see [Azure Storage pricing](https://azure.microsoft.com/pricing/details/storage/tables/).

To start again from the seed data, delete the table rows or the storage account. To remove the storage account completely:

```powershell
az storage account delete --name (azd env get-value engagementStorageAccount) --resource-group (azd env get-value AZURE_RESOURCE_GROUP) --yes
```

Don't run `azd down` to remove only the storage. It removes resources in the environment's resource group, which also contains your Foundry project. Deleting the `.azure\hosted` folder doesn't delete anything in Azure.

## What's next

[Stage 6](06-add-memory.md) gives the agent memory of your instructions, preferences, and follow-up outcomes, kept outside the session like the ledger. Stage 7 then publishes the agent to Teams, where a conversation and a later routine see the same accounts, follow-ups, and memories.
