import itertools
import json
import shutil
from datetime import date
from pathlib import Path

import pytest
from azure.core import MatchConditions
from azure.core.exceptions import ResourceExistsError, ResourceModifiedError, ResourceNotFoundError
from azure.data.tables import UpdateMode

from engagement import azure_storage, review, state, store

SAMPLE_DATA = Path(__file__).resolve().parents[3] / "samples" / "data"
_etags = itertools.count(1)


class Entity(dict):
    """Like azure.data.tables.TableEntity: a dict with the row's etag in metadata."""

    def __init__(self, row, etag):
        super().__init__(row)
        self.metadata = {"etag": etag}


class FakeTable:
    def __init__(self):
        self.rows = {}
        self.etags = {}

    def _store(self, key, row):
        self.rows[key] = row
        self.etags[key] = f'W/"{next(_etags)}"'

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
        key = (entity["PartitionKey"], entity["RowKey"])
        if mode == UpdateMode.MERGE:
            self._store(key, {**self.rows.get(key, {}), **entity})
        else:
            self._store(key, dict(entity))

    def update_entity(self, entity, mode, etag=None, match_condition=None):
        key = (entity["PartitionKey"], entity["RowKey"])
        if key not in self.rows:
            raise ResourceNotFoundError("missing")
        if match_condition == MatchConditions.IfNotModified and self.etags.get(key, 'W/"0"') != etag:
            raise ResourceModifiedError("precondition failed")
        self.upsert_entity(entity, mode)

    def create_entity(self, entity):
        key = (entity["PartitionKey"], entity["RowKey"])
        if key in self.rows:
            raise ResourceExistsError("exists")
        self._store(key, dict(entity))

    def get_entity(self, partition_key, row_key):
        key = (partition_key, row_key)
        if key not in self.rows:
            raise ResourceNotFoundError("missing")
        return Entity(self.rows[key], self.etags.get(key, 'W/"0"'))

    def delete_entity(self, partition_key, row_key):
        self.rows.pop((partition_key, row_key), None)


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

    def delete_blob(self):
        self.blobs.pop(self.name, None)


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
    azure_storage.ensure_seeded.cache_clear()
    yield tables, blobs
    azure_storage.ensure_seeded.cache_clear()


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

    ids = [item.id for item in second.list_open() if item.account_id == "acct-1"]
    assert ids == ["fup-1", "fup-2"]
    completed = second.complete("fup-1")
    assert completed.status == "done" and completed.completed_at
    assert "fup-1" not in [item.id for item in second.list_open()]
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

def test_agent_writes_keep_properties_the_web_app_added(azure):
    tables, _ = azure
    data = store.load()
    accounts = tables.tables["accounts"].rows
    accounts[("default", "acct-contoso")]["milestone"] = "Edited in the web app"
    tables.tables["followups"].rows[("default", "fup-seed-northwind-pricing")]["details"] = "Keep me"

    store.save(data)
    state.get_store().complete("fup-seed-northwind-pricing")

    assert accounts[("default", "acct-contoso")]["milestone"] == "Edited in the web app"
    follow_up = tables.tables["followups"].rows[("default", "fup-seed-northwind-pricing")]
    assert follow_up["details"] == "Keep me" and follow_up["status"] == "done"


def test_new_seed_version_fills_gaps_without_overwriting_edits(azure):
    tables, _ = azure
    accounts = tables.get_table_client("accounts")
    accounts.rows[("default", "acct-contoso")] = {
        "PartitionKey": "default", "RowKey": "acct-contoso", "id": "acct-contoso",
        "name": "Contoso (renamed)", "owner": "Avery Chen", "goal": "g", "last_engagement": "2026-11-20",
    }

    store.load()

    row = accounts.rows[("default", "acct-contoso")]
    assert row["name"] == "Contoso (renamed)", "existing values are kept"
    assert row["milestone"] == "Support org rollout", "missing properties are added"
    assert len(tables.tables["contacts"].rows) > 0
    assert tables.tables["meta"].rows[("default", "seed")]["version"] == azure_storage.SEED_VERSION


def test_related_records_are_filtered_by_account(azure):
    blockers = store.list_related("blockers", "acct-fabrikam")

    assert [b["id"] for b in blockers] == ["blk-fabrikam-security"]
    assert blockers[0]["owners"] == [{"kind": "me"}], "owners are decoded from JSON"


def test_undated_follow_ups_are_listed_last(azure):
    items = state.get_store().list_open()

    assert items[-1].id == "fup-seed-tailwind-apac" and items[-1].due is None