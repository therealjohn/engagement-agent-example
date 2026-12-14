"""Step 13 wire contract: inbox rows and one execution lease per deployment."""

import asyncio
import contextlib
import json
import logging
import os
from contextvars import ContextVar
from dataclasses import dataclass
from datetime import datetime, timedelta, timezone

from azure.core import MatchConditions
from azure.core.exceptions import ResourceExistsError, ResourceModifiedError, ResourceNotFoundError
from azure.data.tables import UpdateMode

from . import azure_storage, runs, store

logger = logging.getLogger(__name__)
BUSY = "I'm finishing another task. Try again in a minute."
LEASE_KEY = "owner"
SETTINGS_KEY = "settings"


class Busy(RuntimeError):
    pass


@dataclass(frozen=True)
class Batch:
    id: str
    scope: str
    source: str
    account_id: str
    depth: int
    deadline: datetime


batch: ContextVar[Batch | None] = ContextVar("engagement_inbox_batch", default=None)


def enabled() -> bool:
    return store.using_azure() and bool(os.getenv("ENGAGEMENT_QUEUE_ENDPOINT"))


def now() -> datetime:
    return datetime.now(timezone.utc)


def stamp(value: datetime) -> str:
    return value.isoformat(timespec="milliseconds").replace("+00:00", "Z")


def table(name: str):
    return azure_storage.table_service().get_table_client(name)


def get(name: str, key: str):
    try:
        return table(name).get_entity(runs.OWNER, key)
    except ResourceNotFoundError as error:
        if getattr(error, "error_code", None) == "TableNotFound":
            raise
        return None


def insert(name: str, key: str, **fields) -> bool:
    try:
        table(name).create_entity({"PartitionKey": runs.OWNER, "RowKey": key, **fields})
    except ResourceExistsError:
        return False
    return True


def merge(name: str, row, **fields) -> bool:
    try:
        table(name).update_entity(
            {"PartitionKey": runs.OWNER, "RowKey": row["RowKey"], **fields},
            mode=UpdateMode.MERGE, etag=row.metadata["etag"], match_condition=MatchConditions.IfNotModified,
        )
    except (ResourceModifiedError, ResourceNotFoundError):
        return False
    return True


def wake() -> None:
    from azure.storage.queue import QueueClient, TextBase64EncodePolicy

    try:
        with QueueClient(
            os.environ["ENGAGEMENT_QUEUE_ENDPOINT"], "wake",
            credential=azure_storage.credential(), message_encode_policy=TextBase64EncodePolicy(),
            connection_timeout=2, read_timeout=2, retry_total=0,
        ) as queue:
            queue.send_message(runs.OWNER, time_to_live=300, timeout=2)
    except Exception:
        logger.exception("Inbox is saved but the wake message failed; the timer will pick it up.")


def publish_approval(action_id: str) -> None:
    """Best effort after the decision. A pending marker lets the timer repair a failed insert."""
    try:
        row = get("pendingactions", action_id)
        if not row or row.get("inbox_state") != "pending" or not row.get("result"):
            return
        created = insert(
            "inbox", f"approval:{action_id}", type="approval_decided", origin="system", priority=0,
            status="pending", received_at=stamp(now()), attempts=0,
            payload=json.dumps({"action_id": action_id, "status": row["status"], "result": row["result"]}),
        )
        merge("pendingactions", row, inbox_state="sent")
        if created:
            wake()
    except Exception:
        logger.exception("Could not publish recorded approval %s; the timer will retry.", action_id)


def _claim_interactive(holder: str) -> bool:
    row = get("lease", LEASE_KEY)
    current = now()
    if row and row.get("holder") and datetime.fromisoformat(row["expires_at"]) > current:
        if row.get("kind") == "background" and (
            not row.get("yield_until") or datetime.fromisoformat(row["yield_until"]) <= current
        ):
            merge("lease", row, yield_until=stamp(current + timedelta(seconds=65)))
        return False
    fields = dict(holder=holder, kind="interactive", response_id="", yield_until="",
                  expires_at=stamp(current + timedelta(seconds=runs.max_seconds() + 60)))
    return merge("lease", row, **fields) if row else insert("lease", LEASE_KEY, **fields)


def _release_interactive(holder: str) -> None:
    row = get("lease", LEASE_KEY)
    if row and row.get("holder") == holder:
        merge("lease", row, holder="", kind="", expires_at="", response_id="")


@contextlib.asynccontextmanager
async def interactive():
    if not enabled():
        yield
        return
    holder = runs.new_run_id()
    loop = asyncio.get_running_loop()
    deadline = loop.time() + 60
    while not await asyncio.to_thread(_claim_interactive, holder):
        if loop.time() >= deadline:
            raise Busy(BUSY)
        await asyncio.sleep(1)
    release = True
    try:
        async with asyncio.timeout(runs.max_seconds()):
            yield
    except (TimeoutError, asyncio.CancelledError):
        release = False  # A synchronous tool canceled in the host may still be unwinding.
        raise
    finally:
        if release:
            try:
                await asyncio.to_thread(_release_interactive, holder)
            except Exception:
                logger.exception("Could not release interactive lease %s; it will expire.", holder)


def bind(holder: str, response_id: str) -> Batch:
    """Admit exactly one Responses request against a live worker claim."""
    for _ in range(3):
        row = get("lease", LEASE_KEY)
        if not row or row.get("holder") != holder or row.get("kind") != "background" or row.get("response_id"):
            break
        deadline = datetime.fromisoformat(row["expires_at"]) - timedelta(seconds=15)
        if deadline <= now():
            break
        if merge("lease", row, response_id=response_id):
            return Batch(holder, row["scope"], row["source_id"], row.get("account_id", ""), row.get("depth", 0), deadline)
    raise Busy("The background batch could not bind its response.")


def set_paused(until: str) -> None:
    table("agentstate").upsert_entity(
        {"PartitionKey": runs.OWNER, "RowKey": SETTINGS_KEY, "paused_until": until}, mode=UpdateMode.MERGE,
    )
