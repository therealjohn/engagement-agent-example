# Copyright (c) Microsoft. All rights reserved.

"""Teams personal chat (stage 8): answer messages and send proactive ones.

The agent serves Teams over the Activity protocol next to the Responses
protocol. Foundry can start each Teams turn, web chat, and routine run in a
different hosted session, so the Teams conversation reference and a short chat
history live in engagement storage. A routine in any session can then message
the owner.
"""

import json
import logging
import re
from contextvars import ContextVar
from typing import Annotated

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

import email_card
import meeting_card
import work_context
from engagement import store

logger = logging.getLogger(__name__)

# One deployment has one owner, so the chat is one row.
TABLE = "teams"
ROW_KEY = "owner"
HISTORY_LIMIT = 20
TEXT_LIMIT = 2000
ADAPTIVE_CARD = "application/vnd.microsoft.card.adaptive"
MESSAGE_RESPONSE = "application/vnd.microsoft.activity.message"
_in_teams_turn: ContextVar[bool] = ContextVar("in_teams_turn", default=False)
REQUEST_ID = re.compile(r"meeting-[0-9a-f]{24}")
# Card actions are routed here whatever their name, so unsupported ones get a clear reply.
ANY_ACTION = re.compile(r".*")
DISMISSED = "Dismissed. I won't propose that meeting again."
DRAFT_DISCARDED = "Discarded the email draft. Nothing was sent."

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
    row = {**_read(), **changes}
    (store.data_root() / "teams.json").write_text(json.dumps(row, indent=2), "utf-8")


def save_conversation(conversation: Conversation) -> None:
    _write({"conversation": json.dumps(conversation.store_item_to_json())})


def load_conversation() -> Conversation | None:
    value = _read().get("conversation")
    return Conversation.from_json_to_store_item(json.loads(value)) if value else None


def load_history() -> list[dict]:
    value = _read().get("history")
    return json.loads(value) if value else []


def append_history(*entries: tuple[str, str]) -> None:
    history = load_history() + [{"role": role, "text": text[:TEXT_LIMIT]} for role, text in entries]
    _write({"history": json.dumps(history[-HISTORY_LIMIT:])})


async def answer(agent: Agent, text: str, activity_id: str | None = None) -> str:
    """Run the agent on a Teams message with the recent Teams history."""
    messages = [Message(item["role"], [item["text"]]) for item in load_history()]
    messages.append(Message("user", [text]))
    # Tools read the activity ID server-side; it never enters the prompt.
    token = _in_teams_turn.set(True)
    try:
        with work_context.source_activity(activity_id):
            response = await agent.run(messages)
    finally:
        _in_teams_turn.reset(token)
    reply = (response.text or "").strip() or "I don't have a reply for that."
    append_history(("user", text), ("assistant", reply))
    return reply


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
        await context.send_activity(Activity(type=ActivityTypes.typing))
        await context.send_activity(await answer(agent, text, context.activity.id))

    # Action.OpenUrl opens the Teams scheduling draft on the client and sends no
    # activity, so it never changes a request or reports that a meeting was set up.
    @app.adaptive_card.action_execute(ANY_ACTION)
    async def on_card_execute(context: TurnContext, state: TurnState, data):
        value = AdaptiveCardInvokeValue.model_validate(context.activity.value)
        reply = handle_card_action(value.action.verb, data)
        if reply is None:
            return AdaptiveCardInvokeResponse(status_code=200)
        if isinstance(reply, dict):
            return AdaptiveCardInvokeResponse(status_code=200, type=ADAPTIVE_CARD, value=reply)
        return AdaptiveCardInvokeResponse(status_code=200, type=MESSAGE_RESPONSE, value=reply)

    # Action.Submit fallback for clients without Action.Execute. It outranks on_message.
    @app.adaptive_card.action_submit(ANY_ACTION, submit_filter="action", rank=RouteRank.FIRST)
    async def on_card_submit(context: TurnContext, state: TurnState, data):
        if data.get("action") in (email_card.EDIT_VERB, email_card.DONE_VERB) and not context.activity.reply_to_id:
            await context.send_activity("I couldn't update that card because its message id is missing. Nothing changed.")
            return
        reply = handle_card_action(data.get("action"), data)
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


def handle_card_action(action: str | None, data) -> str | dict | None:
    """Apply a card action. Return the reply, or None when nothing should be sent.

    Meeting proposals can be dismissed. Email drafts return a replacement card
    for Edit/Done. Older cards' save/discard actions remain supported.
    """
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
    """Send the owner a message in their Teams chat with the agent."""
    await _send_activity(Activity(type=ActivityTypes.message, text=text))
    append_history(("assistant", text))


async def send_card(card: dict, summary: str) -> None:
    """Send the owner an Adaptive Card. The summary goes into the chat history."""
    attachment = Attachment(content_type=ADAPTIVE_CARD, content=card)
    await _send_activity(Activity(type=ActivityTypes.message, summary=summary, attachments=[attachment]))
    append_history(("assistant", summary))


async def present_card(card: dict, summary: str, *, send_to_teams: bool = False) -> str:
    """Return a web card and deliver it to Teams only for a Teams turn or an explicit request."""
    if send_to_teams or _in_teams_turn.get():
        try:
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


@tool(approval_mode="never_require")
async def send_teams_message(
    message: Annotated[str, Field(description="Markdown text to send. Keep it short and scannable.")],
) -> str:
    """Send the user a message in their Teams chat with this agent."""
    try:
        await send(message)
    except TeamsNotConnected as error:
        return f"Not sent: {error}"
    return "Sent to Teams."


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
