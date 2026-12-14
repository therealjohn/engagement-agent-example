"""Persist delete requests and execute only a decision claimed by a card handler."""

import json
import logging
import math
import os
import re
import sqlite3
import uuid
from collections.abc import Callable
from contextlib import closing
from dataclasses import asdict, dataclass
from datetime import datetime, timedelta, timezone

from . import inbox, runs, state, store

logger = logging.getLogger(__name__)
TABLE = "pendingactions"
ACTION_ID = re.compile(r"act-[0-9a-f]{24}")
RECORD_ID = re.compile(r"[^\x00-\x1f\x7f-\x9f/\\#?]{1,200}")
WAITING = "Waiting for your approval. Nothing has been deleted."
MISSING = "I couldn't find that request, so nothing changed."
EXPIRED = "That request expired, so nothing was deleted."
KEPT = "Kept it. Nothing was deleted."
FAILED = "The deletion didn't finish. Check the record before trying again."
ALREADY_REMOVED = "The record was already removed. Nothing else was deleted."


def _delete_account(record_id: str) -> bool:
    if store.get_record("accounts", record_id) is None:
        return False
    return bool(store.delete_account(record_id)["accounts"])


def _delete_label(record_id: str) -> bool:
    if not store.delete_record("labels", record_id):
        return False
    for row in store.list_records("accounts"):
        if row.get("industry_label_id") == record_id:
            store.update_record("accounts", row["id"], {"industry_label_id": "", "updated_at": state.utc_now()})
    return True


@dataclass(frozen=True)
class DeleteTarget:
    argument: str
    table: str
    kind: str
    label: str
    cascade: str = ""
    execute: Callable[[str], bool] | None = None

    def read(self, record_id: str) -> dict | None:
        if self.table == "followups":
            item = state.get_store().get(record_id)
            return asdict(item) if item else None
        return store.get_record(self.table, record_id)

    def delete(self, record_id: str) -> bool:
        return self.execute(record_id) if self.execute else store.delete_record(self.table, record_id)


EXECUTORS = {
    "delete_account": DeleteTarget(
        "account_id", "accounts", "customer", "name",
        "This also deletes its related records, attachments, and logo.", _delete_account,
    ),
    "delete_note": DeleteTarget("note_id", "notes", "note", "body"),
    "delete_contact": DeleteTarget("contact_id", "contacts", "contact", "name"),
    "delete_label": DeleteTarget(
        "label_id", "labels", "label", "name",
        "This also removes the label from customers using it.", _delete_label,
    ),
    "delete_blocker": DeleteTarget("blocker_id", "blockers", "blocker", "title"),
    "delete_follow_up": DeleteTarget(
        "follow_up_id", "followups", "follow-up", "description",
        "This also deletes its steps and notes.", lambda record_id: state.get_store().delete(record_id),
    ),
    "delete_follow_up_step": DeleteTarget("step_id", "followupsteps", "follow-up step", "text"),
}


@dataclass
class PendingAction:
    id: str
    tool: str
    arguments: str
    summary: str
    status: str
    run_id: str
    created_at: str
    expires_at: str
    teams_approver: str = ""
    decided_at: str = ""
    decided_by: str = ""
    result: str = ""


def _now() -> datetime:
    return datetime.now(timezone.utc)


def _ttl() -> timedelta:
    hours = float(os.getenv("APPROVAL_TTL_HOURS") or 24)
    if not math.isfinite(hours) or hours <= 0:
        raise ValueError("APPROVAL_TTL_HOURS must be a positive number.")
    return timedelta(hours=hours)


def _table():
    from . import azure_storage

    return azure_storage.table_service().get_table_client(TABLE)


def _connect() -> sqlite3.Connection:
    path = store.data_root() / "state" / "engagement.sqlite3"
    path.parent.mkdir(parents=True, exist_ok=True)
    connection = sqlite3.connect(path, timeout=10)
    connection.row_factory = sqlite3.Row
    connection.execute("""
        CREATE TABLE IF NOT EXISTS pending_actions (
            id TEXT PRIMARY KEY, tool TEXT NOT NULL, arguments TEXT NOT NULL, summary TEXT NOT NULL,
            status TEXT NOT NULL, run_id TEXT NOT NULL, created_at TEXT NOT NULL, expires_at TEXT NOT NULL,
            teams_approver TEXT NOT NULL, decided_at TEXT NOT NULL, decided_by TEXT NOT NULL, result TEXT NOT NULL
        )
    """)
    return connection


def _insert(action: PendingAction) -> None:
    row = asdict(action)
    if store.using_azure():
        row.pop("id")
        _table().create_entity({"PartitionKey": runs.OWNER, "RowKey": action.id, **row})
        return
    columns = ", ".join(row)
    values = ", ".join("?" for _ in row)
    with closing(_connect()) as connection, connection:
        connection.execute(f"INSERT INTO pending_actions ({columns}) VALUES ({values})", tuple(row.values()))


def _read(action_id: str) -> tuple[PendingAction | None, str | None]:
    if store.using_azure():
        from azure.core.exceptions import ResourceNotFoundError

        try:
            row = _table().get_entity(runs.OWNER, action_id)
        except ResourceNotFoundError:
            return None, None
        fields = {key: row.get(key, "") for key in PendingAction.__dataclass_fields__ if key != "id"}
        return PendingAction(id=action_id, **fields), row.metadata["etag"]
    with closing(_connect()) as connection:
        row = connection.execute("SELECT * FROM pending_actions WHERE id = ?", (action_id,)).fetchone()
    return (PendingAction(**dict(row)) if row else None), None


def get(action_id: str) -> PendingAction | None:
    return _read(action_id)[0] if ACTION_ID.fullmatch(action_id) else None


def request(tool: str, record_id: str, *, teams_approver: str = "") -> PendingAction | None:
    target = EXECUTORS[tool]
    if not RECORD_ID.fullmatch(record_id) or not record_id.strip():
        return None
    row = target.read(record_id)
    if row is None:
        return None
    label = " ".join(str(row.get(target.label) or "").split())
    if len(label) > 160:
        label = label[:157] + "..."
    kind = "status update" if target.table == "notes" and row.get("kind") == "update" else target.kind
    summary = f'Delete the {kind} "{label}"' if label else f"Delete this {kind}"
    account_id = row.get("account_id")
    if target.table == "followupsteps" and (follow_up := state.get_store().get(row["followup_id"])):
        account_id = follow_up.account_id
    if account_id and (account := store.get_record("accounts", account_id)):
        summary += f" for {account['name']}"
    summary += "." + (f" {target.cascade}" if target.cascade else "")
    now = _now()
    action = PendingAction(
        id=f"act-{uuid.uuid4().hex[:24]}", tool=tool, arguments=json.dumps({target.argument: record_id}),
        summary=summary, status="pending", run_id=runs.current_run_id() or "",
        created_at=now.isoformat(), expires_at=(now + _ttl()).isoformat(), teams_approver=teams_approver,
    )
    _insert(action)
    runs.mark_outcome("deferred")
    return action


def _claim(action: PendingAction, etag: str | None, *, status: str, at: str, actor: str, result: str) -> bool:
    if store.using_azure():
        from azure.core import MatchConditions
        from azure.core.exceptions import ResourceModifiedError, ResourceNotFoundError
        from azure.data.tables import UpdateMode

        if not etag:
            raise RuntimeError("Approval row has no ETag.")
        try:
            _table().update_entity(
                {"PartitionKey": runs.OWNER, "RowKey": action.id, "status": status, "decided_at": at,
                 "decided_by": actor, "result": result,
                 **({"inbox_state": "pending"} if result and inbox.enabled() else {})},
                mode=UpdateMode.MERGE, etag=etag, match_condition=MatchConditions.IfNotModified,
            )
        except (ResourceModifiedError, ResourceNotFoundError):
            return False
        return True
    with closing(_connect()) as connection, connection:
        return connection.execute(
            """UPDATE pending_actions SET status = ?, decided_at = ?, decided_by = ?, result = ?
               WHERE id = ? AND status = 'pending'""",
            (status, at, actor, result, action.id),
        ).rowcount == 1


def _finish(action_id: str, status: str, result: str) -> None:
    if store.using_azure():
        from azure.data.tables import UpdateMode

        _table().update_entity(
            {"PartitionKey": runs.OWNER, "RowKey": action_id, "status": status, "result": result,
             **({"inbox_state": "pending"} if inbox.enabled() else {})},
            mode=UpdateMode.MERGE,
        )
        return
    with closing(_connect()) as connection, connection:
        connection.execute("UPDATE pending_actions SET status = ?, result = ? WHERE id = ?", (status, result, action_id))


def decide(action_id: str, *, approve: bool, actor: str, teams_approver: str | None = None) -> str | None:
    """Claim the decision before touching CRM. A losing click doesn't execute or send a confirmation."""
    if not ACTION_ID.fullmatch(action_id):
        return MISSING
    action, etag = _read(action_id)
    if action is None or (teams_approver is not None and action.teams_approver != teams_approver):
        return MISSING
    if action.status != "pending":
        if action.status == "expired" and action.decided_by == "system:timer":
            return EXPIRED
        return None

    now = _now()
    if now >= datetime.fromisoformat(action.expires_at):
        status, result = "expired", EXPIRED
    elif approve:
        status, result = "approved", ""
    else:
        status, result = "rejected", KEPT
    if not _claim(action, etag, status=status, at=now.isoformat(), actor=actor, result=result):
        return None
    if status != "approved":
        if inbox.enabled():
            inbox.publish_approval(action_id)
        return result

    try:
        target = EXECUTORS[action.tool]
        arguments = json.loads(action.arguments)
        if not isinstance(arguments, dict) or set(arguments) != {target.argument}:
            raise ValueError("Invalid stored delete arguments.")
        record_id = arguments[target.argument]
        if not isinstance(record_id, str) or not RECORD_ID.fullmatch(record_id) or not record_id.strip():
            raise ValueError("Invalid stored record ID.")
        result = f"Deleted the {target.kind}." if target.delete(record_id) else ALREADY_REMOVED
    except Exception:
        # A cascade may have partly succeeded. Report the failure and never replay this approval.
        logger.exception("Approved deletion failed for action %s", action_id)
        status, result = "failed", FAILED
    _finish(action_id, status, result)
    if inbox.enabled():
        inbox.publish_approval(action_id)
    return result
