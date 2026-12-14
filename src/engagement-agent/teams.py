# Copyright (c) Microsoft. All rights reserved.

"""Teams personal chat (stage 8): answer messages and send proactive ones.

The agent serves Teams over the Activity protocol next to the Responses
protocol. Foundry can start each Teams turn, web chat, and routine run in a
different hosted session, so the Teams conversation reference and a short chat
history live in engagement storage. A routine in any session can then message
the owner.
"""

import asyncio
import hashlib
import json
import logging
import os
import re
import threading
import uuid
from contextvars import ContextVar
from datetime import datetime, time, timedelta, timezone
from typing import Annotated
from zoneinfo import ZoneInfo

from agent_framework import Agent, Message, tool
from microsoft_agents.activity import (
    Activity,
    ActivityTypes,
    AdaptiveCardInvokeResponse,
    AdaptiveCardInvokeValue,
    Attachment,
)
from microsoft_agents.hosting.core import AgentApplication, RouteRank, TurnContext, TurnState
from microsoft_agents.hosting.core.app.proactive import (
    Conversation,
    Proactive,
    ProactiveOptions,
)
from pydantic import Field

import approval_card
import email_card
import meeting_card
import work_context
from engagement import approvals, inbox, runs, store

logger = logging.getLogger(__name__)

# One deployment has one owner, so the chat is one row.
TABLE = "teams"
ROW_KEY = "owner"
OUTBOX_TABLE = "outbox"
HISTORY_LIMIT = 20
HISTORY_KEEP = 12
SUMMARY_BATCH = HISTORY_LIMIT - HISTORY_KEEP
TEXT_LIMIT = 2000
ADAPTIVE_CARD = "application/vnd.microsoft.card.adaptive"
MESSAGE_RESPONSE = "application/vnd.microsoft.activity.message"
_in_teams_turn: ContextVar[bool] = ContextVar("in_teams_turn", default=False)
_approval_turn: ContextVar[TurnContext | None] = ContextVar("approval_turn", default=None)
APPROVAL_VERBS = (approval_card.APPROVE_VERB, approval_card.REJECT_VERB)
REQUEST_ID = re.compile(r"meeting-[0-9a-f]{24}")
# Card actions are routed here whatever their name, so unsupported ones get a clear reply.
ANY_ACTION = re.compile(r".*")
DISMISSED = "Dismissed. I won't propose that meeting again."
DRAFT_DISCARDED = "Discarded the email draft. Nothing was sent."
TIMED_OUT = "That took longer than I'm allowed to run. Ask again, or ask for a smaller piece of it."
ALREADY_SENT = "Already sent to Teams earlier, so it wasn't sent again."
SENDING_ELSEWHERE = "Another run is sending this to Teams right now, so it wasn't sent again."
_local_lock = threading.Lock()

MeetingRequestId = Annotated[
    str,
    Field(pattern=REQUEST_ID.pattern, description="Request id from list_meeting_requests or start_work_scan."),
]
DraftId = Annotated[str, Field(pattern=email_card.DRAFT_ID.pattern, description="Draft id from list_email_drafts.")]

WELCOME = (
    "Hi! I review your customer engagement. Ask me for today's plan, what "
    "follow-ups are open, or to log a note on a customer. I'll also message you "
    "here after each daily review."
)

_app: AgentApplication | None = None
_proactive: Proactive | None = None


class TeamsNotConnected(RuntimeError):
    pass


def _read() -> dict:
    if store.using_azure():
        from engagement import azure_storage

        return azure_storage.read_entity(TABLE, ROW_KEY) or {}
    path = store.data_root() / "teams.json"
    return json.loads(path.read_text("utf-8")) if path.exists() else {}


def _write(changes: dict) -> None:
    if store.using_azure():
        from engagement import azure_storage

        azure_storage.merge_entity(TABLE, ROW_KEY, changes)
        return
    with _local_lock:
        row = {**_read(), **changes}
        (store.data_root() / "teams.json").write_text(json.dumps(row, indent=2), "utf-8")


def _update(change) -> None:
    """Read the row, apply change(row) -> changes, and write it without losing a concurrent update."""
    if store.using_azure():
        from engagement import azure_storage

        azure_storage.update_with_etag(TABLE, ROW_KEY, change)
        return
    # One local process writes teams.json, so a lock is enough.
    with _local_lock:
        row = _read()
        row.update(change(row))
        (store.data_root() / "teams.json").write_text(json.dumps(row, indent=2), "utf-8")


def save_conversation(conversation: Conversation) -> None:
    _write({"conversation": json.dumps(conversation.store_item_to_json())})


def load_conversation() -> Conversation | None:
    value = _read().get("conversation")
    return Conversation.from_json_to_store_item(json.loads(value)) if value else None


def load_history() -> list[dict]:
    value = _read().get("history")
    return json.loads(value) if value else []


def load_summary() -> str:
    return str(_read().get("history_summary") or "")


def append_history(*entries: tuple[str, str]) -> None:
    added = [{"role": role, "text": text[:TEXT_LIMIT]} for role, text in entries]

    def change(row: dict) -> dict:
        history = json.loads(row["history"]) if row.get("history") else []
        return {"history": json.dumps(history + added)}

    _update(change)


async def compact_history() -> None:
    history = load_history()
    if len(history) < HISTORY_LIMIT:
        return
    import helpers

    older = history[:SUMMARY_BATCH]
    run = runs.start(trigger="history_compaction", source_id="teams-history")
    try:
        with runs.active(run.id):
            summary = await helpers.summarize_conversation(load_summary(), older)
    except BaseException as error:
        runs.finish(run.id, "failed", error=f"{type(error).__name__}: {error}")
        raise
    runs.finish(run.id, "succeeded")
    encoded = json.dumps(older)

    def change(row: dict) -> dict:
        current = json.loads(row["history"]) if row.get("history") else []
        if json.dumps(current[:SUMMARY_BATCH]) != encoded:
            return {}
        return {
            "history_summary": summary,
            "history": json.dumps(current[SUMMARY_BATCH:]),
        }

    _update(change)


async def answer(agent: Agent, text: str, activity_id: str | None = None) -> str:
    """Run the agent on a Teams message with the recent Teams history."""
    await dispatch_outbox()
    try:
        await compact_history()
    except Exception:
        logger.exception("Couldn't compact Teams conversation history.")
    summary = load_summary()
    messages = ([Message("system", [f"Conversation summary:\n{summary}"])] if summary else [])
    messages.extend(Message(item["role"], [item["text"]]) for item in load_history()[-HISTORY_LIMIT:])
    messages.append(Message("user", [text]))
    # Tools read the activity ID server-side; it never enters the prompt.
    token = _in_teams_turn.set(True)
    try:
        with work_context.source_activity(activity_id), runs.triggered_by("teams", activity_id):
            # Function middleware caps tool calls; this also stops a model call that never returns.
            async with asyncio.timeout(runs.max_seconds() + 90), inbox.interactive():
                response = await agent.run(messages)
    except inbox.Busy:
        return inbox.BUSY
    except TimeoutError:
        logger.warning("Teams turn for activity %s timed out", activity_id)
        response = None
        reply = TIMED_OUT
    finally:
        _in_teams_turn.reset(token)
    if response is not None:
        reply = (response.text or "").strip() or "I don't have a reply for that."
    append_history(("user", text), ("assistant", reply))
    return reply


async def reply_once(context: TurnContext, agent: Agent, text: str) -> None:
    """Answer a Teams message once. A redelivered activity with the same ID gets no second reply."""
    activity_id = context.activity.id

    async def respond() -> str:
        await context.send_activity(Activity(type=ActivityTypes.typing))
        token = _approval_turn.set(context)
        try:
            reply = await answer(agent, text, activity_id)
        finally:
            _approval_turn.reset(token)
        await context.send_activity(reply)
        try:
            await compact_history()
        except Exception:
            logger.exception("Couldn't compact Teams conversation history.")
        return reply

    if not activity_id:
        await respond()
        return
    await runs.once(f"reply:{activity_id}", respond)


def _approval_recipient(context: TurnContext) -> str:
    activity = context.activity
    conversation, sender = activity.conversation, activity.from_property
    if activity.channel_id != "msteams" or not conversation or not sender:
        return ""
    if conversation.is_group or conversation.conversation_type not in (None, "personal"):
        return ""
    if not conversation.id or not sender.id:
        return ""
    return hashlib.sha256(json.dumps([conversation.id, sender.id]).encode("utf-8")).hexdigest()


async def request_delete(tool_name: str, record_id: str) -> str:
    turn = _approval_turn.get()
    recipient = _approval_recipient(turn) if turn else ""
    if turn and not recipient:
        return "Open a personal Teams chat to request deletion. Nothing has been deleted."
    action = await asyncio.to_thread(approvals.request, tool_name, record_id, teams_approver=recipient)
    if action is None:
        return "That record wasn't found. Nothing has been deleted."
    card = approval_card.render(action)
    if turn:
        await turn.send_activity(Activity(
            type=ActivityTypes.message, summary=approvals.WAITING,
            attachments=[Attachment(content_type=ADAPTIVE_CARD, content=card)],
        ))
    return json.dumps({"message": approvals.WAITING, "adaptive_card": card})


def attach(app: AgentApplication, agent: Agent) -> None:
    """Register the Teams handlers on the host's M365 app."""
    global _app, _proactive
    _app = app
    _proactive = Proactive(app, ProactiveOptions())

    @app.activity(ActivityTypes.conversation_update)
    async def on_install(context: TurnContext, state: TurnState):
        added = context.activity.members_added or []
        if any(member.id == context.activity.recipient.id for member in added):
            save_conversation(Conversation.from_turn_context(context))
            await context.send_activity(WELCOME)

    @app.activity(ActivityTypes.message)
    async def on_message(context: TurnContext, state: TurnState):
        text = (context.activity.text or "").strip()
        if not text:
            return
        save_conversation(Conversation.from_turn_context(context))
        await reply_once(context, agent, text)

    # Action.OpenUrl opens the Teams scheduling draft on the client and sends no
    # activity, so it never changes a request or reports that a meeting was set up.
    @app.adaptive_card.action_execute(ANY_ACTION)
    async def on_card_execute(context: TurnContext, state: TurnState, data):
        value = AdaptiveCardInvokeValue.model_validate(context.activity.value)
        reply = await _dispatch_card_action(context, value.action.verb, data)
        if reply is None:
            return AdaptiveCardInvokeResponse(status_code=200)
        if isinstance(reply, dict):
            return AdaptiveCardInvokeResponse(status_code=200, type=ADAPTIVE_CARD, value=reply)
        return AdaptiveCardInvokeResponse(status_code=200, type=MESSAGE_RESPONSE, value=reply)

    # Action.Submit fallback for clients without Action.Execute. It outranks on_message.
    @app.adaptive_card.action_submit(ANY_ACTION, submit_filter="action", rank=RouteRank.FIRST)
    async def on_card_submit(context: TurnContext, state: TurnState, data):
        action = data.get("action")
        if action in (*APPROVAL_VERBS, email_card.EDIT_VERB, email_card.DONE_VERB) and not context.activity.reply_to_id:
            await context.send_activity("I couldn't update that card because its message id is missing. Nothing changed.")
            return
        reply = await _dispatch_card_action(context, action, data)
        if isinstance(reply, dict):
            await context.update_activity(Activity(
                type=ActivityTypes.message, id=context.activity.reply_to_id,
                attachments=[Attachment(content_type=ADAPTIVE_CARD, content=reply)],
            ))
        elif reply is not None:
            await context.send_activity(reply)

    @app.error
    async def on_error(context: TurnContext, error: Exception):
        logger.exception("Teams turn failed", exc_info=error)
        await context.send_activity("Sorry, something went wrong. Try again in a moment.")


async def _dispatch_card_action(context: TurnContext, action: str | None, data) -> str | dict | None:
    if action in APPROVAL_VERBS:
        return await asyncio.to_thread(handle_card_action, action, data, approver=_approval_recipient(context))
    return handle_card_action(action, data)


def handle_card_action(action: str | None, data, *, approver: str = "") -> str | dict | None:
    """Apply a card action. Return the reply, or None when nothing should be sent.

    Meeting proposals can be dismissed. Email drafts and delete approvals can
    return replacement cards. Older drafts' save/discard actions remain supported.
    """
    if action in APPROVAL_VERBS:
        action_id = data.get("actionId") if isinstance(data, dict) else None
        if not approver or not isinstance(action_id, str) or not approvals.ACTION_ID.fullmatch(action_id):
            return approvals.MISSING
        message = approvals.decide(
            action_id, approve=action == approval_card.APPROVE_VERB, actor=f"teams:{approver}",
            teams_approver=approver,
        )
        return approval_card.resolved(message) if message is not None else None
    if action in (email_card.SAVE_VERB, email_card.DISCARD_VERB, email_card.EDIT_VERB, email_card.DONE_VERB):
        return _handle_draft_action(action, data)
    if action != meeting_card.DISMISS_VERB:
        return "That card action isn't supported, so nothing changed."
    request_id = data.get("requestId") if isinstance(data, dict) else None
    if not isinstance(request_id, str) or not REQUEST_ID.fullmatch(request_id):
        return "That card is missing its meeting request, so nothing changed."
    outcome = work_context.dismiss_meeting(request_id)
    if outcome == "missing":
        return "I couldn't find that meeting request, so nothing changed."
    if outcome == "closed":
        return "That meeting is already on your calendar, so nothing changed."
    if outcome == "already_dismissed":
        return None
    append_history(("assistant", DISMISSED))
    return DISMISSED


def _handle_draft_action(action: str, data) -> str | dict | None:
    draft_id = data.get("draftId") if isinstance(data, dict) else None
    if not isinstance(draft_id, str) or not email_card.DRAFT_ID.fullmatch(draft_id):
        return "That card is missing its email draft, so nothing changed."
    if action in (email_card.EDIT_VERB, email_card.DONE_VERB):
        draft = work_context.read_draft(draft_id)
        if draft is None:
            return "I couldn't find that email draft, so nothing changed."
        if draft.get("status") != "draft":
            return "That draft is already closed, so nothing changed."
        if action == email_card.DONE_VERB:
            body = data.get("body")
            if not isinstance(body, str):
                return "That card didn't include the draft body, so nothing changed."
            outcome, message = work_context.edit_draft(draft_id, body=body)
            if outcome != "updated":
                return message
            draft = work_context.read_draft(draft_id)
        return email_card.render(
            draft_id=draft_id, to=draft["to"], subject=draft["subject"],
            body=draft["body"], editing=action == email_card.EDIT_VERB,
        )
    if action == email_card.DISCARD_VERB:
        outcome = work_context.discard_draft(draft_id)
        if outcome == "missing":
            return "I couldn't find that email draft, so nothing changed."
        if outcome == "closed":
            return "That draft was already closed, so nothing changed."
        if outcome == "already_discarded":
            return None
        append_history(("assistant", DRAFT_DISCARDED))
        return DRAFT_DISCARDED
    body = data.get("body")
    if not isinstance(body, str):
        return "That card didn't include the draft body, so nothing changed."
    outcome, message = work_context.edit_draft(draft_id, body=body)
    if outcome == "updated":
        append_history(("assistant", message))
    return message


async def send(text: str) -> None:
    """Queue and deliver a message through the durable outbox."""
    await _queue_message(Activity(type=ActivityTypes.message, text=text), text)


async def send_card(card: dict, summary: str) -> None:
    """Queue and deliver an Adaptive Card through the durable outbox."""
    attachment = Attachment(content_type=ADAPTIVE_CARD, content=card)
    await _queue_message(Activity(type=ActivityTypes.message, summary=summary, attachments=[attachment]), summary)


async def present_card(
    card: dict,
    summary: str,
    *,
    send_to_teams: bool = False,
    once_key: str | None = None,
    already_sent: str = ALREADY_SENT,
) -> str:
    """Return a web card and deliver it to Teams only for a Teams turn or an explicit request.

    once_key makes an explicit send happen at most once; a retried routine run with the same
    key doesn't send the card again, and the tool result is already_sent. Replies in a Teams
    turn are deduplicated per message instead.
    """
    if send_to_teams or _in_teams_turn.get():
        try:
            if once_key and not _in_teams_turn.get():

                async def deliver() -> str:
                    await send_card(card, summary)
                    return summary

                sent = await runs.once(once_key, deliver, done=already_sent, busy=SENDING_ELSEWHERE)
                if sent in (already_sent, SENDING_ELSEWHERE):
                    return json.dumps({"message": sent, "adaptive_card": card})
            else:
                await send_card(card, summary)
        except TeamsNotConnected as error:
            return json.dumps({"message": f"Not sent to Teams: {error}", "adaptive_card": card})
    return json.dumps({"message": summary, "adaptive_card": card})


async def _send_activity(activity: Activity) -> None:
    if _app is None or _proactive is None:
        raise TeamsNotConnected("Teams isn't enabled in this process.")
    conversation = load_conversation()
    if conversation is None:
        raise TeamsNotConnected(
            "No Teams chat yet. Install the app in Teams and send the agent a message first."
        )
    await _proactive.send_activity(_app.adapter, conversation, activity)
    runs.mark_sent()


def is_connected() -> bool:
    return _app is not None and _proactive is not None


def _outbox_rows() -> list[dict]:
    if store.using_azure():
        from engagement import azure_storage

        table = azure_storage.table_service().get_table_client(OUTBOX_TABLE)
        return [
            {k: v for k, v in row.items() if k not in ("PartitionKey", "RowKey")}
            | {"id": row["RowKey"]}
            for row in table.query_entities("PartitionKey eq @pk", parameters={"pk": "default"})
        ]
    path = store.data_root() / "outbox.json"
    return json.loads(path.read_text("utf-8")) if path.exists() else []


def _outbox_create(row: dict) -> bool:
    if store.using_azure():
        from azure.core.exceptions import ResourceExistsError
        from engagement import azure_storage

        try:
            azure_storage.table_service().get_table_client(OUTBOX_TABLE).create_entity(
                {"PartitionKey": "default", "RowKey": row["id"], **{k: v for k, v in row.items() if k != "id"}}
            )
            return True
        except ResourceExistsError:
            return False
    with _local_lock:
        rows = _outbox_rows()
        if any(item["id"] == row["id"] for item in rows):
            return False
        rows.append(row)
        root = store.data_root()
        root.mkdir(parents=True, exist_ok=True)
        (root / "outbox.json").write_text(json.dumps(rows, indent=2), "utf-8")
        return True


def _outbox_change(row_id: str, change) -> dict:
    if store.using_azure():
        from engagement import azure_storage

        return azure_storage.update_with_etag(OUTBOX_TABLE, row_id, change)
    with _local_lock:
        rows = _outbox_rows()
        for row in rows:
            if row["id"] == row_id:
                row.update(change(row))
                root = store.data_root()
                root.mkdir(parents=True, exist_ok=True)
                (root / "outbox.json").write_text(json.dumps(rows, indent=2), "utf-8")
                return row
    raise KeyError(f"Outbox row {row_id} does not exist.")


def _deliver_after() -> str:
    batch = inbox.batch.get()
    if not batch or batch.scope not in {"schedule", "follow_up"}:
        return datetime.now(timezone.utc).isoformat(timespec="seconds")
    window = os.getenv("QUIET_HOURS", "20:00-07:30").strip()
    zone = ZoneInfo(os.getenv("QUIET_HOURS_TIME_ZONE", "UTC"))
    try:
        start_text, end_text = window.split("-", maxsplit=1)
        start = time.fromisoformat(start_text)
        end = time.fromisoformat(end_text)
    except ValueError as error:
        raise ValueError("QUIET_HOURS must use HH:MM-HH:MM.") from error
    now = datetime.now(zone)
    current = now.timetz().replace(tzinfo=None)
    quiet = start <= current < end if start < end else current >= start or current < end
    if not quiet:
        return now.astimezone(timezone.utc).isoformat(timespec="seconds")
    end_date = now.date() if current < end else now.date() + timedelta(days=1)
    due = datetime.combine(end_date, end, zone)
    return due.astimezone(timezone.utc).isoformat(timespec="seconds")


async def _queue_message(activity: Activity, summary: str) -> None:
    run_id = runs.current_run_id() or uuid.uuid4().hex
    content = activity.model_dump(mode="json", exclude_none=True)
    digest = hashlib.sha256(json.dumps(content, sort_keys=True).encode("utf-8")).hexdigest()[:24]
    row_id = hashlib.sha256(f"{run_id}:{digest}".encode("utf-8")).hexdigest()
    row = {
        "id": row_id,
        "key": f"{run_id}:{digest}",
        "activity": json.dumps(content, ensure_ascii=False),
        "summary": summary[:2000],
        "deliver_after": _deliver_after(),
        "status": "pending",
        "attempts": 0,
        "created_at": datetime.now(timezone.utc).isoformat(timespec="seconds"),
        "sent_at": "",
        "error": "",
    }
    _outbox_create(row)
    await dispatch_outbox()


async def dispatch_outbox() -> int:
    """Send due outbox messages through the agent's existing Teams adapter."""
    now = datetime.now(timezone.utc)
    sent = 0
    for row in sorted(_outbox_rows(), key=lambda item: item.get("created_at", "")):
        if row.get("status") == "sent" or row.get("deliver_after", "") > now.isoformat(timespec="seconds"):
            continue
        stale = False
        if row.get("status") == "sending":
            try:
                stale = now - datetime.fromisoformat(row.get("sending_at", "")) > timedelta(minutes=5)
            except ValueError:
                stale = True
        if row.get("status") not in {"pending", "sending"} or (row.get("status") == "sending" and not stale):
            continue
        claimed = False

        def claim(current: dict) -> dict:
            nonlocal claimed
            if current.get("status") == "pending" or (
                current.get("status") == "sending" and stale
            ):
                claimed = True
                return {"status": "sending", "sending_at": now.isoformat(timespec="seconds"),
                        "attempts": int(current.get("attempts") or 0) + 1}
            return {}

        current = _outbox_change(row["id"], claim)
        if not claimed:
            continue
        try:
            activity = Activity.model_validate_json(current["activity"])
            await _send_activity(activity)
        except Exception as error:
            _outbox_change(row["id"], lambda _current: {
                "status": "failed" if int(current.get("attempts") or 0) >= 5 else "pending",
                "error": f"{type(error).__name__}: {error}"[:1000],
            })
            raise
        _outbox_change(row["id"], lambda _current: {
            "status": "sent", "sent_at": datetime.now(timezone.utc).isoformat(timespec="seconds"), "error": "",
        })
        append_history(("assistant", current.get("summary", "")))
        sent += 1
    return sent


@tool(approval_mode="never_require")
async def send_teams_message(
    message: Annotated[str, Field(description="Markdown text to send. Keep it short and scannable.")],
) -> str:
    """Send the user a message in their Teams chat with this agent."""

    async def deliver() -> str:
        await send(message)
        return "Sent to Teams."

    run_id = runs.current_run_id()
    background = inbox.batch.get()
    try:
        if run_id is None:
            return await deliver()
        if background and background.scope == "follow_up":
            return await runs.once(
                f"follow-up-message:{background.source}", deliver,
                done="This follow-up already sent its Teams update.", busy=SENDING_ELSEWHERE,
            )
        # Stops the same text being sent twice in one interactive run.
        return await runs.once(
            runs.text_key("teams-message", run_id, message), deliver,
            done="Already sent this exact message in this run, so it wasn't sent again.",
            busy=SENDING_ELSEWHERE,
        )
    except TeamsNotConnected as error:
        return f"Not sent: {error}"


@tool(approval_mode="never_require")
async def send_meeting_proposal(request_id: MeetingRequestId) -> str:
    """Send the user a meeting proposal card in Teams for a request that check_meeting_request found no
    calendar event for. Only the card is sent; it never schedules a meeting or sends an invite."""
    _, message = await work_context.propose_meeting(request_id)
    return message


@tool(approval_mode="never_require")
async def show_email_draft(draft_id: DraftId) -> str:
    """Show a saved draft in Teams and web, read-only with Edit/Done. Never sends email."""
    draft = work_context.read_draft(draft_id)
    if draft is None:
        return f"No draft with id {draft_id!r}; nothing was shown."
    if draft.get("status") != "draft":
        return f"That draft is {draft.get('status')}, so there's nothing to review."
    try:
        card = email_card.render(
            draft_id=draft_id, to=draft["to"], subject=draft.get("subject", ""), body=draft.get("body", "")
        )
    except email_card.EmailCardError as error:
        return f"Not shown: {error}"
    return await present_card(card, "Email draft ready for review. No email was sent.", send_to_teams=True)
