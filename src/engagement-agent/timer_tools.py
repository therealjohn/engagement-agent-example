"""Tools for scheduling and managing a later check on a customer."""

import asyncio
import hashlib
import re
import uuid
from datetime import datetime, timedelta, timezone
from zoneinfo import ZoneInfo

from agent_framework import tool

import work_context
from engagement import inbox, runs, store

CHECK_ID = re.compile(r"check-[a-f0-9]{24}")
UNAVAILABLE = "Background scheduling isn't configured here. No check was scheduled or changed."
_write_lock = asyncio.Lock()
INSTRUCTIONS = (
    "When asked to check a customer later, use schedule_check with a date, time and one-sentence reason. "
    "Only say the check was scheduled if the tool confirms it. Use list_checks and cancel_check to manage "
    "existing checks. Pause/resume tools affect background work only. Never change these settings without "
    "an explicit user request."
)


def resolve(when: str, current: datetime, zone: ZoneInfo) -> datetime | None:
    value = when.strip().lower()
    relative = re.fullmatch(r"in (\d{1,5}) (minute|hour)s?", value)
    if relative:
        minutes = int(relative[1]) * (60 if relative[2] == "hour" else 1)
        return current + timedelta(minutes=minutes)
    match = re.fullmatch(r"(\S+)(?:\s+(\d{1,2}:\d{2}))?", value)
    if not match:
        return None
    day = work_context._resolve_day(match[1], current.astimezone(zone).date())
    clock = work_context._resolve_time(match[2] or "09:00")
    if not day or not clock:
        return None
    local = datetime.combine(day, clock)
    start = local.replace(tzinfo=zone).astimezone(timezone.utc)
    # Reject ambiguous and nonexistent local clock times at DST transitions.
    if start.astimezone(zone).replace(tzinfo=None) != local or (
        local.replace(tzinfo=zone, fold=0).utcoffset() != local.replace(tzinfo=zone, fold=1).utcoffset()
    ):
        return None
    return start


def _zone() -> ZoneInfo:
    import os

    return ZoneInfo(os.getenv("ENGAGEMENT_TIME_ZONE") or "America/New_York")


def _open(account_id: str | None = None):
    return list(inbox.table("timers").query_entities(
        "PartitionKey eq @owner and kind eq 'follow_up' and enabled eq true" +
        (" and account_id eq @account" if account_id else ""),
        parameters={"owner": runs.OWNER, **({"account": account_id} if account_id else {})},
    ))


def _schedule(when: str, reason: str, account_id: str) -> str:
    current = inbox.now()
    zone = _zone()
    due = resolve(when, current, zone)
    if due is None or not current + timedelta(minutes=10) <= due <= current + timedelta(days=30):
        return "Choose an unambiguous date and time between 10 minutes and 30 days from now. No check was scheduled."
    reason = reason.strip()
    if not reason or len(reason) > 400:
        return "Give a reason of 1 to 400 characters. No check was scheduled."
    if store.get_record("accounts", account_id) is None:
        return "That customer wasn't found. No check was scheduled."
    batch = inbox.batch.get()
    if batch:
        if batch.scope != "follow_up" or batch.depth >= 1 or batch.account_id != account_id:
            return "This background run can't schedule another check for that customer."
        ident = hashlib.sha256(batch.source.encode()).hexdigest()[:24]
        if inbox.get("timers", f"check-{ident}"):
            return "This check already scheduled its one follow-up."
    else:
        ident = uuid.uuid4().hex[:24]
    if len(_open(account_id)) >= 3:
        return "That customer already has three open checks. Cancel one before scheduling another."
    key = f"check-{ident}"
    if not inbox.insert(
        "timers", key, kind="follow_up", enabled=True, account_id=account_id, input=reason, due_at=inbox.stamp(due),
        created_by="agent" if batch else "user", created_at=inbox.stamp(current), time_zone=zone.key,
        cron="", depth=1 if batch else 0,
    ):
        return "This check already scheduled its one follow-up."
    return f"Scheduled check {key} for {due.astimezone(zone):%A, %B %d at %H:%M %Z}."


@tool(approval_mode="never_require")
async def schedule_check(when: str, reason: str, account_id: str) -> str:
    """Schedule a customer check: 'in 15 minutes', 'in 2 hours', or a date/weekday with optional HH:MM."""
    if not inbox.enabled():
        return UNAVAILABLE
    async with _write_lock:
        return await asyncio.to_thread(_schedule, when, reason, account_id)


@tool(approval_mode="never_require")
async def list_checks(account_id: str | None = None) -> str:
    """List pending customer checks, optionally for one customer ID."""
    if not inbox.enabled():
        return UNAVAILABLE
    rows = sorted(await asyncio.to_thread(_open, account_id), key=lambda row: row["due_at"])
    return "\n".join(f"{r['RowKey']} ({r['account_id']}, {r['due_at']}): {r['input']}" for r in rows[:30]) or "No open checks."


def _cancel(check_id: str) -> str:
    row = inbox.get("timers", check_id) if CHECK_ID.fullmatch(check_id) else None
    if not row or not row.get("enabled") or row["kind"] != "follow_up":
        return "That check isn't open. Nothing changed."
    if row.get("firing_id"):
        return "That check is already moving to the inbox and can't be canceled here."
    if not inbox.merge("timers", row, enabled=False, cancelled=True):
        return "That check changed while being canceled. List open checks to see its current status."
    return "Canceled the check. It won't start a new run."


@tool(approval_mode="never_require")
async def cancel_check(check_id: str) -> str:
    """Cancel an open customer check by ID."""
    return await asyncio.to_thread(_cancel, check_id) if inbox.enabled() else UNAVAILABLE


@tool(approval_mode="never_require")
async def pause_agent(until: str) -> str:
    """Pause background work until the given local YYYY-MM-DD or weekday, optionally with HH:MM."""
    if not inbox.enabled():
        return UNAVAILABLE
    current = inbox.now()
    due = resolve(until, current, _zone())
    if not due or not current < due <= current + timedelta(days=30):
        return "Choose a future pause end within 30 days. Nothing changed."
    await asyncio.to_thread(inbox.set_paused, inbox.stamp(due))
    return f"Background work is paused until {due.astimezone(_zone()):%A, %B %d at %H:%M %Z}. Chat still works."


@tool(approval_mode="never_require")
async def resume_agent() -> str:
    """Resume background work. The worker picks up pending events on its next tick."""
    if not inbox.enabled():
        return UNAVAILABLE
    await asyncio.to_thread(inbox.set_paused, "")
    return "Background work has resumed."


TOOLS = [schedule_check, list_checks, cancel_check, pause_agent, resume_agent]
