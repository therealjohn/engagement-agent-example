"""Azure Table and Blob storage for engagement data when the agent runs in Foundry.

Every hosted session reads and writes the same storage account, so data
survives new sessions, new agent versions, and routine runs. The web app
(stage 7) reads and writes the same tables, so every write here merges
properties instead of replacing the row.
"""

import json
import os
import random
import time
from collections.abc import Callable
from dataclasses import MISSING, asdict, fields
from functools import lru_cache
from pathlib import Path

from azure.core import MatchConditions
from azure.core.exceptions import ResourceExistsError, ResourceModifiedError, ResourceNotFoundError
from azure.data.tables import TableServiceClient, UpdateMode
from azure.identity import DefaultAzureCredential
from azure.storage.blob import BlobServiceClient, ContentSettings

from . import store
from .state import FollowUp, utc_now

# One deployment has one owner, so all rows share a partition. Tables are named
# after store.FILES and store.CRM_FILES, plus followups and meta.
PARTITION = "default"
FOLLOW_UPS_TABLE = "followups"
META_TABLE = "meta"
PLANS_CONTAINER = "plans"
ATTACHMENTS_CONTAINER = "attachments"
LOGOS_CONTAINER = "logos"

# Bump when the seed files gain new tables or properties. Seeding adds missing
# rows and missing properties only, so it never overwrites anyone's edits.
SEED_VERSION = 2
SEED_TABLES = (*store.FILES, FOLLOW_UPS_TABLE, *store.CRM_FILES)


def check_config() -> None:
    for name in ("ENGAGEMENT_TABLE_ENDPOINT", "ENGAGEMENT_BLOB_ENDPOINT"):
        if not os.environ.get(name):
            raise store.DataError(f"{name} is not set. See stage 5.")


@lru_cache
def credential() -> DefaultAzureCredential:
    return DefaultAzureCredential()


@lru_cache
def table_service():
    return TableServiceClient(os.environ["ENGAGEMENT_TABLE_ENDPOINT"], credential=credential())


@lru_cache
def blob_service():
    return BlobServiceClient(os.environ["ENGAGEMENT_BLOB_ENDPOINT"], credential=credential())


def _entity(row: dict) -> dict:
    """Turn a JSON row into a table entity. Lists and objects are stored as JSON text."""
    entity = {"PartitionKey": PARTITION, "RowKey": row["id"]}
    for key, value in row.items():
        if value is None:
            continue
        entity[key] = json.dumps(value) if isinstance(value, (list, dict)) else value
    return entity


def _to_entity(record) -> dict:
    return _entity(asdict(record))


def _from_entity(record_type, entity):
    # Tables don't store None, so a missing property without a default reads as None.
    return record_type(
        **{
            field.name: entity.get(field.name)
            for field in fields(record_type)
            if field.name in entity or field.default is MISSING
        }
    )


def _plain(entity) -> dict:
    """Return a table entity as a dictionary without the storage keys."""
    row = {k: v for k, v in entity.items() if k not in ("PartitionKey", "RowKey")}
    for key in ("owners",):
        if isinstance(row.get(key), str):
            try:
                row[key] = json.loads(row[key])
            except json.JSONDecodeError:
                pass
    return row


def _list(name: str, record_type) -> list:
    table = table_service().get_table_client(name)
    entities = table.query_entities("PartitionKey eq @pk", parameters={"pk": PARTITION})
    return sorted((_from_entity(record_type, entity) for entity in entities), key=lambda r: r.id)


def _upsert(data: store.EngagementData) -> None:
    for name in store.FILES:
        table = table_service().get_table_client(name)
        for record in getattr(data, name):
            table.upsert_entity(_to_entity(record), mode=UpdateMode.MERGE)


def _seed_folder() -> Path | None:
    value = os.environ.get("ENGAGEMENT_SEED_DIR")
    if not value:
        return None
    folder = Path(value)
    if not folder.is_absolute():
        folder = Path(__file__).resolve().parents[1] / folder
    if not folder.is_dir():
        raise store.DataError(f"ENGAGEMENT_SEED_DIR ({folder}) does not exist.")
    return folder


def _fill_missing(name: str, row: dict) -> None:
    table = table_service().get_table_client(name)
    entity = _entity(row)
    try:
        table.create_entity(entity)
        return
    except ResourceExistsError:
        pass
    current = table.get_entity(PARTITION, row["id"])
    missing = {k: v for k, v in entity.items() if k not in current}
    if missing:
        table.upsert_entity(
            {"PartitionKey": PARTITION, "RowKey": row["id"], **missing}, mode=UpdateMode.MERGE
        )


@lru_cache
def ensure_seeded() -> None:
    """Copy the seed JSON into the tables once per seed version."""
    folder = _seed_folder()
    if folder is None:
        return
    meta = table_service().get_table_client(META_TABLE)
    try:
        version = int(meta.get_entity(PARTITION, "seed").get("version", 0))
    except ResourceNotFoundError:
        version = 0
    if version >= SEED_VERSION:
        return
    store.validate(store.read_json_folder(folder))
    for name in SEED_TABLES:
        for row in store.read_rows(folder / f"{name}.json"):
            _fill_missing(name, row)
    meta.upsert_entity(
        {"PartitionKey": PARTITION, "RowKey": "seed", "version": SEED_VERSION},
        mode=UpdateMode.MERGE,
    )


def load() -> store.EngagementData:
    ensure_seeded()
    loaded = {name: _list(name, record_type) for name, record_type in store.FILES.items()}
    return store.EngagementData(**loaded)


def save(data: store.EngagementData) -> None:
    _upsert(data)


def list_records(name: str, account_id: str | None = None) -> list[dict]:
    ensure_seeded()
    table = table_service().get_table_client(name)
    if account_id is None:
        entities = table.query_entities("PartitionKey eq @pk", parameters={"pk": PARTITION})
    else:
        entities = table.query_entities(
            "PartitionKey eq @pk and account_id eq @account",
            parameters={"pk": PARTITION, "account": account_id},
        )
    return [_plain(entity) for entity in entities]


def get_record(name: str, record_id: str) -> dict | None:
    ensure_seeded()
    try:
        return _plain(table_service().get_table_client(name).get_entity(PARTITION, record_id))
    except ResourceNotFoundError:
        return None


def read_entity(name: str, row_key: str) -> dict | None:
    """Read one row from a table that isn't part of the seeded CRM data."""
    try:
        return _plain(table_service().get_table_client(name).get_entity(PARTITION, row_key))
    except ResourceNotFoundError:
        return None


def merge_entity(name: str, row_key: str, changes: dict) -> None:
    """Blind merge. Use update_with_etag when the new value depends on the current one."""
    entity = {"PartitionKey": PARTITION, "RowKey": row_key, **changes}
    table_service().get_table_client(name).upsert_entity(entity, mode=UpdateMode.MERGE)


class ConflictError(RuntimeError):
    """Another writer kept changing the row, so the update gave up."""


def update_with_etag(name: str, row_key: str, change: Callable[[dict], dict], attempts: int = 5) -> dict:
    """Read a row, apply change() to it, and write the result only if nobody changed it meanwhile.

    change() receives the current row without storage keys ({} when it doesn't exist) and
    returns the properties to set. It may run more than once, so it must not have side effects.
    """
    client = table_service().get_table_client(name)
    for attempt in range(attempts):
        try:
            current = client.get_entity(PARTITION, row_key)
            etag = current.metadata["etag"]
        except ResourceNotFoundError:
            current, etag = None, None
        changes = change(_plain(current) if current is not None else {})
        entity = {"PartitionKey": PARTITION, "RowKey": row_key, **changes}
        try:
            if etag is None:
                client.create_entity(entity)
            else:
                client.update_entity(
                    entity, mode=UpdateMode.MERGE, etag=etag, match_condition=MatchConditions.IfNotModified
                )
            return {**(_plain(current) if current is not None else {}), **changes}
        except (ResourceModifiedError, ResourceExistsError):
            time.sleep(min(0.1 * 2**attempt, 2) + random.random() / 10)
    raise ConflictError(f"{name}/{row_key} kept changing; try again.")


def add_related(name: str, record: dict) -> None:
    table_service().get_table_client(name).create_entity(_entity(record))


def update_record(name: str, record_id: str, changes: dict) -> dict | None:
    if get_record(name, record_id) is None:
        return None
    table = table_service().get_table_client(name)
    table.upsert_entity(_entity({**changes, "id": record_id}), mode=UpdateMode.MERGE)
    return get_record(name, record_id)


def delete_record(name: str, record_id: str) -> bool:
    if get_record(name, record_id) is None:
        return False
    table_service().get_table_client(name).delete_entity(PARTITION, record_id)
    return True


def _delete_where(name: str, field: str, value: str) -> list[dict]:
    table = table_service().get_table_client(name)
    rows = list(
        table.query_entities(
            f"PartitionKey eq @pk and {field} eq @value", parameters={"pk": PARTITION, "value": value}
        )
    )
    for row in rows:
        table.delete_entity(PARTITION, row["RowKey"])
    return rows


def delete_account(account_id: str) -> dict[str, int]:
    """Delete an account and the rows and blobs the agent and web app keep for it."""
    ensure_seeded()
    counts = {}
    for name in (*store.ACCOUNT_CHILD_TABLES, "attachments"):
        rows = _delete_where(name, "account_id", account_id)
        counts[name] = len(rows)
        if name == "attachments":
            for row in rows:
                if row.get("blob"):
                    blob_service().get_blob_client(ATTACHMENTS_CONTAINER, row["blob"]).delete_blob()
    counts[FOLLOW_UPS_TABLE] = TableFollowUpStore().delete_for_account(account_id)
    account = get_record("accounts", account_id)
    if account and account.get("logo_blob"):
        blob_service().get_blob_client(LOGOS_CONTAINER, account["logo_blob"]).delete_blob()
    counts["accounts"] = int(delete_record("accounts", account_id))
    return counts


def _due_order(item: FollowUp) -> tuple:
    # Follow-ups created in the web app may have no due date; list them last.
    return (item.due or "9999-12-31", item.id)


class TableFollowUpStore:
    """Azure Table implementation of the follow-up storage interface."""

    def __init__(self):
        ensure_seeded()
        self.table = table_service().get_table_client(FOLLOW_UPS_TABLE)

    def list_open(self) -> list[FollowUp]:
        entities = self.table.query_entities(
            "PartitionKey eq @pk and status eq @status",
            parameters={"pk": PARTITION, "status": "open"},
        )
        items = [_from_entity(FollowUp, entity) for entity in entities]
        return sorted(items, key=_due_order)

    def add(
        self, follow_up_id: str, account_id: str, description: str, owner: str, due: str
    ) -> FollowUp:
        saved = FollowUp(follow_up_id, account_id, description, owner, due, "open", utc_now(), None)
        self.table.create_entity(_to_entity(saved))
        return saved

    def get(self, follow_up_id: str) -> FollowUp | None:
        try:
            return _from_entity(FollowUp, self.table.get_entity(PARTITION, follow_up_id))
        except ResourceNotFoundError:
            return None

    def update(self, follow_up_id: str, changes: dict) -> FollowUp | None:
        if self.get(follow_up_id) is None:
            return None
        self.table.upsert_entity(
            {"PartitionKey": PARTITION, "RowKey": follow_up_id, **changes, "updated_at": utc_now()},
            mode=UpdateMode.MERGE,
        )
        return self.get(follow_up_id)

    def delete(self, follow_up_id: str) -> bool:
        if self.get(follow_up_id) is None:
            return False
        self.table.delete_entity(PARTITION, follow_up_id)
        for child in store.FOLLOW_UP_CHILD_TABLES:
            _delete_where(child, "followup_id", follow_up_id)
        return True

    def delete_for_account(self, account_id: str) -> int:
        rows = _delete_where(FOLLOW_UPS_TABLE, "account_id", account_id)
        for row in rows:
            for child in store.FOLLOW_UP_CHILD_TABLES:
                _delete_where(child, "followup_id", row["RowKey"])
        return len(rows)

    def complete(self, follow_up_id: str) -> FollowUp | None:
        try:
            entity = self.table.get_entity(PARTITION, follow_up_id)
        except ResourceNotFoundError:
            return None
        saved = _from_entity(FollowUp, entity)
        if saved.status == "open":
            saved.status = "done"
            saved.completed_at = utc_now()
            self.table.upsert_entity(
                {
                    "PartitionKey": PARTITION,
                    "RowKey": follow_up_id,
                    "status": saved.status,
                    "completed_at": saved.completed_at,
                },
                mode=UpdateMode.MERGE,
            )
        return saved


def write_plan(markdown: str, name: str) -> str:
    blob = blob_service().get_blob_client(PLANS_CONTAINER, name)
    blob.upload_blob(
        markdown.encode("utf-8"),
        overwrite=True,
        content_settings=ContentSettings(content_type="text/markdown; charset=utf-8"),
    )
    return blob.url
