"""Run records, run limits, and side effects that must happen once (stage 11).

Every agent run, whichever surface starts it, gets a row in the `runs` table.
Tools find the current run through a context variable; the model never sees or
supplies it. Side effects that must not repeat claim an idempotency key in the
`effects` table first. Locally both tables live in the SQLite database that
state.py uses; hosted, they are Azure tables in the engagement storage account.
"""

from __future__ import annotations

import contextlib
import hashlib
import logging
import os
import sqlite3
import threading
import time
import uuid
from collections.abc import Awaitable, Callable
from contextvars import ContextVar
from dataclasses import asdict, dataclass, field
from datetime import datetime, timedelta, timezone
from typing import Any, Literal

from agent_framework import AgentMiddleware, FunctionMiddleware, MiddlewareTermination

from . import store
from .state import utc_now

logger = logging.getLogger(__name__)

RUNS_TABLE = "runs"
EFFECTS_TABLE = "effects"
OWNER = "default"  # One deployment has one owner until per-owner partitions exist.
ERROR_LIMIT = 1000
RESULT_LIMIT = 2000
# Runtime kwarg that carries the run ID from the run middleware to the tool middleware.
RUN_KWARG = "engagement_run_id"
# Tool calls the model may still attempt after the limit message before the run is ended.
OVER_LIMIT_GRACE = 2
LIMIT_MESSAGE = (
    "This run reached its limit. Don't call more tools. Stop, and report what you finished and what is left."
)

Status = Literal["running", "succeeded", "failed", "capped"]
Outcome = Literal["sent", "silent", "deferred", ""]


def max_tool_calls() -> int:
    return int(os.getenv("RUN_MAX_TOOL_CALLS") or 40)


def max_seconds() -> float:
    return float(os.getenv("RUN_MAX_SECONDS") or 300)


def stale_after() -> timedelta:
    """An effect still `started` after this long belongs to a run that stopped."""
    return timedelta(seconds=max_seconds() + 60)


@dataclass
class Run:
    id: str
    owner: str
    trigger: str
    source_id: str
    caller: str
    status: str
    outcome: str
    started_at: str
    ended_at: str
    tool_calls: int
    error: str
    input_tokens: int = 0
    cached_tokens: int = 0
    output_tokens: int = 0


@dataclass
class _Live:
    """In-process counters for a run that hasn't finished."""

    run: Run
    started: float = field(default_factory=time.monotonic)
    tool_calls: int = 0
    over_limit: int = 0
    capped: bool = False
    sent: bool = False
    finished: bool = False


_live: dict[str, _Live] = {}
_live_lock = threading.Lock()

_trigger: ContextVar[str] = ContextVar("engagement_run_trigger", default="responses")
_source: ContextVar[str] = ContextVar("engagement_run_source", default="")
_current: ContextVar[str | None] = ContextVar("engagement_run_id", default=None)


def new_run_id() -> str:
    """Run IDs sort by start time: run-20261214T120000123456Z-3f9a0c1d."""
    return f"run-{datetime.now(timezone.utc):%Y%m%dT%H%M%S%fZ}-{uuid.uuid4().hex[:8]}"


@contextlib.contextmanager
def triggered_by(trigger: str, source_id: str | None = None):
    """Label the runs started inside this block, for example a Teams turn."""
    trigger_token = _trigger.set(trigger)
    source_token = _source.set(source_id or "")
    try:
        yield
    finally:
        _source.reset(source_token)
        _trigger.reset(trigger_token)


@contextlib.contextmanager
def active(run_id: str | None):
    """Make run_id the current run for tools called inside this block."""
    token = _current.set(run_id)
    try:
        yield
    finally:
        _current.reset(token)


def current_run_id() -> str | None:
    return _current.get()


# Storage -------------------------------------------------------------------


def _sqlite_path():
    return store.data_root() / "state" / "engagement.sqlite3"


def _connect() -> sqlite3.Connection:
    path = _sqlite_path()
    path.parent.mkdir(parents=True, exist_ok=True)
    connection = sqlite3.connect(path, timeout=10)
    connection.row_factory = sqlite3.Row
    connection.execute(
        """
        CREATE TABLE IF NOT EXISTS runs (
            id TEXT PRIMARY KEY, owner TEXT NOT NULL, trigger TEXT NOT NULL, source_id TEXT NOT NULL,
            caller TEXT NOT NULL, status TEXT NOT NULL, outcome TEXT NOT NULL, started_at TEXT NOT NULL,
            ended_at TEXT NOT NULL, tool_calls INTEGER NOT NULL, error TEXT NOT NULL
        )
        """
    )
    existing = {row["name"] for row in connection.execute("PRAGMA table_info(runs)")}
    for column in ("input_tokens", "cached_tokens", "output_tokens"):
        if column not in existing:
            connection.execute(f"ALTER TABLE runs ADD COLUMN {column} INTEGER NOT NULL DEFAULT 0")
    connection.execute(
        """
        CREATE TABLE IF NOT EXISTS effects (
            id TEXT PRIMARY KEY, key TEXT NOT NULL, run_id TEXT NOT NULL, status TEXT NOT NULL,
            started_at TEXT NOT NULL, finished_at TEXT NOT NULL, result TEXT NOT NULL
        )
        """
    )
    return connection


def _table(name: str):
    from . import azure_storage

    return azure_storage.table_service().get_table_client(name)


def _save_run(run: Run) -> None:
    row = asdict(run)
    if store.using_azure():
        from azure.data.tables import UpdateMode

        entity = {"PartitionKey": run.owner, "RowKey": run.id, **{k: v for k, v in row.items() if k != "id"}}
        _table(RUNS_TABLE).upsert_entity(entity, mode=UpdateMode.MERGE)
        return
    with contextlib.closing(_connect()) as connection, connection:
        columns = ", ".join(row)
        connection.execute(
            f"INSERT OR REPLACE INTO runs ({columns}) VALUES ({', '.join('?' for _ in row)})", tuple(row.values())
        )


def get_run(run_id: str, owner: str = OWNER) -> Run | None:
    if store.using_azure():
        from azure.core.exceptions import ResourceNotFoundError

        try:
            entity = _table(RUNS_TABLE).get_entity(owner, run_id)
        except ResourceNotFoundError:
            return None
        return Run(id=run_id, **{
            f: entity.get(f, 0 if f.endswith("_tokens") else None)
            for f in Run.__dataclass_fields__ if f != "id"
        })
    with contextlib.closing(_connect()) as connection:
        row = connection.execute("SELECT * FROM runs WHERE id = ?", (run_id,)).fetchone()
    return Run(**dict(row)) if row else None


def list_runs(owner: str = OWNER) -> list[Run]:
    """All runs for the owner, newest first."""
    if store.using_azure():
        entities = _table(RUNS_TABLE).query_entities("PartitionKey eq @pk", parameters={"pk": owner})
        runs = [
            Run(id=e["RowKey"], **{
                f: e.get(f, 0 if f.endswith("_tokens") else None)
                for f in Run.__dataclass_fields__ if f != "id"
            })
            for e in entities
        ]
    else:
        with contextlib.closing(_connect()) as connection:
            runs = [Run(**dict(row)) for row in connection.execute("SELECT * FROM runs WHERE owner = ?", (owner,))]
    return sorted(runs, key=lambda run: run.id, reverse=True)


# Run lifecycle -------------------------------------------------------------


def start(trigger: str | None = None, source_id: str | None = None, caller: str = "", *, run_id: str | None = None) -> Run:
    run = Run(
        id=run_id or new_run_id(),
        owner=OWNER,
        trigger=trigger or _trigger.get(),
        source_id=(source_id if source_id is not None else _source.get())[:200],
        caller=caller[:200],
        status="running",
        outcome="",
        started_at=utc_now(),
        ended_at="",
        tool_calls=0,
        error="",
    )
    with _live_lock:
        _live[run.id] = _Live(run)
    try:
        _save_run(run)
    except Exception:  # A missing record must not stop the user's run.
        logger.exception("Couldn't record the start of run %s", run.id)
    return run


def finish(run_id: str, status: Status, error: str = "") -> None:
    """Record how a run ended. Only the first call for a run counts."""
    with _live_lock:
        live = _live.pop(run_id, None)
    if live is None or live.finished:
        return
    live.finished = True
    run = live.run
    run.status = "capped" if live.capped and status == "succeeded" else status
    run.outcome = run.outcome or ("sent" if live.sent else "silent")
    run.ended_at = utc_now()
    run.tool_calls = live.tool_calls
    run.error = error[:ERROR_LIMIT]
    try:
        _save_run(run)
    except Exception:
        logger.exception("Couldn't record the end of run %s", run_id)


def mark_sent(run_id: str | None = None) -> None:
    """Note that the run delivered a message or card to the user in Teams."""
    live = _live.get(run_id or current_run_id() or "")
    if live is not None:
        live.sent = True


def mark_outcome(outcome: Outcome, run_id: str | None = None) -> None:
    live = _live.get(run_id or current_run_id() or "")
    if live is not None:
        live.run.outcome = outcome


def record_usage(run_id: str | None, usage: dict) -> None:
    """Accumulate model usage from a completed Responses API event."""
    if not run_id:
        return
    live = _live.get(run_id)
    if live is None:
        return
    live.run.input_tokens += max(0, int(usage.get("input_tokens") or 0))
    live.run.cached_tokens += max(0, int(usage.get("cached_tokens") or 0))
    live.run.output_tokens += max(0, int(usage.get("output_tokens") or 0))
    try:
        _save_run(live.run)
    except Exception:
        logger.exception("Couldn't record token usage for run %s", run_id)


def _count_tool_call(run_id: str) -> tuple[bool, bool]:
    """Count a tool call. Return (over the limit, past the grace calls after it)."""
    live = _live.get(run_id)
    if live is None:
        return False, False
    live.tool_calls += 1
    over = live.tool_calls > max_tool_calls() or time.monotonic() - live.started > max_seconds()
    if over:
        live.capped = True
        live.over_limit += 1
    return over, live.over_limit > OVER_LIMIT_GRACE


# Middleware ----------------------------------------------------------------


def _set_span_attributes(run: Run) -> None:
    try:
        from opentelemetry import trace

        span = trace.get_current_span()
        span.set_attribute("engagement.run_id", run.id)
        span.set_attribute("engagement.trigger", run.trigger)
        span.set_attribute("engagement.owner", run.owner)
    except Exception:  # Tracing is optional; never fail a run over it.
        logger.debug("Couldn't set run span attributes", exc_info=True)


def _caller() -> str:
    try:
        from azure.ai.agentserver.core import get_request_context

        return get_request_context().user_id or ""
    except Exception:
        return ""


def _session() -> str:
    try:
        from azure.ai.agentserver.core import get_request_context

        return get_request_context().session_id or ""
    except Exception:
        return ""


class _StreamEnd:
    """Wraps each pull of a streaming run: makes the run current for its tools and records the end."""

    def __init__(self, run_id: str):
        self.run_id = run_id
        self._scope: contextlib.AbstractContextManager | None = None

    def __enter__(self):
        self._scope = active(self.run_id)
        self._scope.__enter__()
        return self

    def __exit__(self, exc_type, exc, tb):
        self._scope.__exit__(exc_type, exc, tb)
        if exc_type is None:
            return False
        if issubclass(exc_type, StopAsyncIteration):
            finish(self.run_id, "succeeded")
        else:
            finish(self.run_id, "failed", error=f"{exc_type.__name__}: {exc}")
        return False


class RunRecorder(AgentMiddleware):
    """Record every agent run, whether Teams, web chat, or a routine started it."""

    async def process(self, context, call_next: Callable[[], Awaitable[None]]) -> None:
        from . import inbox

        background = inbox.batch.get()
        trigger = "inbox" if background else _trigger.get()
        run = start(
            trigger=trigger, source_id=background.source if background else _source.get() or _session(),
            caller=_caller(), run_id=background.id if background else None,
        )
        _set_span_attributes(run)
        context.function_invocation_kwargs[RUN_KWARG] = run.id
        try:
            from teams import dispatch_outbox, is_connected

            if is_connected():
                await dispatch_outbox()
            with active(run.id):
                await call_next()
        except BaseException as error:
            finish(run.id, "failed", error=f"{type(error).__name__}: {error}")
            raise
        result = context.result
        if context.stream and hasattr(result, "with_pull_context_manager"):
            # The stream runs after this returns; tool calls and the end happen during its pulls.
            result.with_pull_context_manager(lambda: _StreamEnd(run.id))
            return
        if trigger == "teams" and getattr(result, "text", ""):
            mark_sent(run.id)
        finish(run.id, "succeeded")


_BACKGROUND_READ = {
    "list_accounts", "get_account_details", "list_follow_ups", "get_review_worklist",
    "list_contacts", "list_notes", "list_blockers", "list_labels", "list_follow_up_steps",
}
_BACKGROUND_TOOLS = {
    "schedule": _BACKGROUND_READ | {"save_review_plan", "show_status_update"},
    "follow_up": _BACKGROUND_READ | {"schedule_check", "send_teams_message"},
    "external": _BACKGROUND_READ,
    "approval_decided": set(),
}


class RunLimits(FunctionMiddleware):
    """Count tool calls and elapsed time for the current run, and stop the run at its limits."""

    async def process(self, context, call_next: Callable[[], Awaitable[None]]) -> None:
        from . import inbox

        run_id = context.kwargs.get(RUN_KWARG) or current_run_id()
        if not run_id:
            await call_next()
            return
        live = _live.get(run_id)
        if live is not None and live.run.outcome == "deferred":
            message = "Wait for the user to decide on the approval card before taking further action."
            context.result = message
            raise MiddlewareTermination(message, result=message)
        over, past_grace = _count_tool_call(run_id)
        if past_grace:
            logger.warning("Run %s kept calling tools after its limit; ending it.", run_id)
            context.result = LIMIT_MESSAGE
            raise MiddlewareTermination(LIMIT_MESSAGE, result=LIMIT_MESSAGE)
        if over:
            context.result = LIMIT_MESSAGE
            return
        background = inbox.batch.get()
        if background and context.function.name not in _BACKGROUND_TOOLS.get(background.scope, set()):
            context.result = "This tool isn't allowed in a background run. Continue without it."
            return
        try:
            from opentelemetry import trace

            trace.get_current_span().set_attribute("engagement.run_id", run_id)
        except Exception:
            pass
        with active(run_id):
            await call_next()


def middleware() -> list:
    return [RunRecorder(), RunLimits()]


# Effects -------------------------------------------------------------------


@dataclass
class Claim:
    """The state of an idempotency key after trying to claim it."""

    status: Literal["claimed", "done", "busy"]
    row_id: str
    result: str = ""
    started_at: str = ""


def _row_id(key: str) -> str:
    return hashlib.sha256(key.encode("utf-8")).hexdigest()


def _is_stale(started_at: str) -> bool:
    try:
        started = datetime.fromisoformat(started_at)
    except (TypeError, ValueError):
        return True
    return datetime.now(timezone.utc) - started > stale_after()


def claim(key: str) -> Claim:
    """Claim an idempotency key before a side effect.

    `claimed`: do the effect, then call complete() or release(). `done`: the effect already
    happened; its result is attached. `busy`: another run claimed it recently.
    A key left `started` longer than stale_after() belongs to a run that stopped. It's claimed
    again, so the effect can repeat once; for messages to the user, a duplicate is better than
    a missing message.
    """
    row_id = _row_id(key)
    run_id = current_run_id() or ""
    now = utc_now()
    if store.using_azure():
        return _claim_table(row_id, key, run_id, now)
    return _claim_sqlite(row_id, key, run_id, now)


def _claim_table(row_id: str, key: str, run_id: str, now: str) -> Claim:
    from azure.core import MatchConditions
    from azure.core.exceptions import ResourceExistsError, ResourceModifiedError, ResourceNotFoundError
    from azure.data.tables import UpdateMode

    table = _table(EFFECTS_TABLE)
    entity = {
        "PartitionKey": OWNER, "RowKey": row_id, "key": key[:1000], "run_id": run_id,
        "status": "started", "started_at": now, "finished_at": "", "result": "",
    }
    try:
        table.create_entity(entity)
        return Claim("claimed", row_id, started_at=now)
    except ResourceExistsError:
        pass
    try:
        existing = table.get_entity(OWNER, row_id)
    except ResourceNotFoundError:  # Released between the two calls; try once more.
        try:
            table.create_entity(entity)
            return Claim("claimed", row_id, started_at=now)
        except ResourceExistsError:
            return Claim("busy", row_id)
    if existing.get("status") == "done":
        return Claim("done", row_id, result=existing.get("result", ""))
    if not _is_stale(existing.get("started_at", "")):
        return Claim("busy", row_id, started_at=existing.get("started_at", ""))
    try:
        table.update_entity(
            entity, mode=UpdateMode.REPLACE, etag=existing.metadata["etag"], match_condition=MatchConditions.IfNotModified
        )
    except ResourceModifiedError:
        return Claim("busy", row_id)
    return Claim("claimed", row_id, started_at=now)


def _claim_sqlite(row_id: str, key: str, run_id: str, now: str) -> Claim:
    with contextlib.closing(_connect()) as connection, connection:
        try:
            connection.execute(
                "INSERT INTO effects VALUES (?, ?, ?, 'started', ?, '', '')", (row_id, key, run_id, now)
            )
            return Claim("claimed", row_id, started_at=now)
        except sqlite3.IntegrityError:
            pass
        existing = connection.execute("SELECT * FROM effects WHERE id = ?", (row_id,)).fetchone()
        if existing["status"] == "done":
            return Claim("done", row_id, result=existing["result"])
        if not _is_stale(existing["started_at"]):
            return Claim("busy", row_id, started_at=existing["started_at"])
        taken = connection.execute(
            "UPDATE effects SET run_id = ?, started_at = ? WHERE id = ? AND status = 'started' AND started_at = ?",
            (run_id, now, row_id, existing["started_at"]),
        ).rowcount
    return Claim("claimed", row_id, started_at=now) if taken else Claim("busy", row_id)


def complete(claimed: Claim, result: str) -> None:
    if store.using_azure():
        from azure.data.tables import UpdateMode

        _table(EFFECTS_TABLE).upsert_entity(
            {"PartitionKey": OWNER, "RowKey": claimed.row_id, "status": "done",
             "finished_at": utc_now(), "result": result[:RESULT_LIMIT]},
            mode=UpdateMode.MERGE,
        )
        return
    with contextlib.closing(_connect()) as connection, connection:
        connection.execute(
            "UPDATE effects SET status = 'done', finished_at = ?, result = ? WHERE id = ?",
            (utc_now(), result[:RESULT_LIMIT], claimed.row_id),
        )


def release(claimed: Claim) -> None:
    """Give a key back after the effect failed, so a later attempt can do it."""
    if store.using_azure():
        _table(EFFECTS_TABLE).delete_entity(OWNER, claimed.row_id)
        return
    with contextlib.closing(_connect()) as connection, connection:
        connection.execute("DELETE FROM effects WHERE id = ? AND status = 'started'", (claimed.row_id,))


async def once(key: str, action: Callable[[], Awaitable[str]], *, done: str = "", busy: str = "") -> str:
    """Run an async side effect at most once per key, and return its result.

    If the effect already happened, return `done` (or the stored result) without running it.
    If another run is doing it right now, return `busy`. If the action raises, the key is released.
    """
    claimed = claim(key)
    if claimed.status == "done":
        return done or claimed.result
    if claimed.status == "busy":
        return busy or "Another run is doing this right now, so it wasn't done again."
    try:
        result = await action()
    except BaseException:
        release(claimed)
        raise
    complete(claimed, result)
    return result


def text_key(prefix: str, *parts: Any) -> str:
    """Build an idempotency key from stable parts, hashing free text."""
    *ids, text = parts
    digest = hashlib.sha256(str(text).encode("utf-8")).hexdigest()[:16]
    return ":".join([prefix, *(str(part) for part in ids), digest])
