import asyncio
import json
from unittest.mock import MagicMock

import pytest
from microsoft_agents.activity import Activity, ChannelAccount, ConversationAccount, ConversationReference
from microsoft_agents.hosting.core import AgentApplication, ChannelAdapter, Connections, MemoryStorage, TurnContext
from microsoft_agents.hosting.core.app.proactive import Conversation

import approval_card
import crm_tools
import email_card
import meeting_card
import helpers
import teams
import work_context as wc
from engagement import approvals, runs, store
from test_crm_tools import backend  # noqa: F401
from test_work_context import _pending, _request, _scan_and_check, calendar, connected, frozen  # noqa: F401

REAL_SEND_CARD = teams.send_card  # The calendar fixture replaces it with a fake.


def _conversation():
    reference = ConversationReference(
        channel_id="msteams",
        service_url="https://smba.trafficmanager.net/amer/",
        conversation={"id": "a:personal-chat"},
        user={"id": "29:user"},
        agent={"id": "28:agent"},
    )
    return Conversation(claims={"aud": "app-id"}, conversation_reference=reference)


def test_conversation_reference_survives_a_round_trip(backend):  # noqa: F811
    assert teams.load_conversation() is None
    teams.save_conversation(_conversation())

    loaded = teams.load_conversation()
    assert loaded.conversation_reference.conversation.id == "a:personal-chat"
    assert loaded.conversation_reference.service_url == "https://smba.trafficmanager.net/amer/"


def test_history_compaction_keeps_recent_turns_and_truncates_long_text(backend, monkeypatch):  # noqa: F811
    teams.append_history(*[("user", f"message {i}") for i in range(25)])
    teams.append_history(("assistant", "x" * 5000))

    async def summarize(previous, turns):
        assert previous == ""
        assert len(turns) == teams.SUMMARY_BATCH
        return "Summary of early turns."

    monkeypatch.setattr(helpers, "summarize_conversation", summarize)
    asyncio.run(teams.compact_history())
    history = teams.load_history()
    assert len(history) == 18
    assert history[0]["text"] == "message 8"
    assert len(history[-1]["text"]) == teams.TEXT_LIMIT
    assert teams.load_summary() == "Summary of early turns."


def test_outbox_deduplicates_and_delivers_deferred_messages_once(backend, monkeypatch):  # noqa: F811
    sent = []

    async def send(activity):
        sent.append(activity.text)

    monkeypatch.setattr(teams, "_send_activity", send)
    future = (teams.datetime.now(teams.timezone.utc) + teams.timedelta(hours=1)).isoformat(timespec="seconds")
    monkeypatch.setattr(teams, "_deliver_after", lambda: future)
    with runs.active("run-outbox-test"):
        asyncio.run(teams.send("A scheduled update"))
        asyncio.run(teams.send("A scheduled update"))
    assert sent == []
    assert len(teams._outbox_rows()) == 1
    row_id = teams._outbox_rows()[0]["id"]
    teams._outbox_change(row_id, lambda _row: {"deliver_after": "2000-01-01T00:00:00+00:00"})
    assert asyncio.run(teams.dispatch_outbox()) == 1
    assert asyncio.run(teams.dispatch_outbox()) == 0
    assert sent == ["A scheduled update"]


def test_send_tool_explains_when_no_teams_chat_exists(backend, monkeypatch):  # noqa: F811
    monkeypatch.setattr(teams, "_app", object())
    monkeypatch.setattr(teams, "_proactive", object())

    result = asyncio.run(teams.send_teams_message.func("hello"))
    assert result.startswith("Not sent: No Teams chat yet")


def test_send_fails_clearly_when_teams_is_not_attached(monkeypatch):
    monkeypatch.setattr(teams, "_app", None)
    with pytest.raises(teams.TeamsNotConnected):
        asyncio.run(teams.send("hello"))


def test_teams_turn_gives_tools_the_real_activity_id(backend, monkeypatch):  # noqa: F811
    import work_context

    monkeypatch.setattr(work_context, "_now", lambda: work_context.datetime(2026, 12, 11, 15, tzinfo=work_context.timezone.utc))
    seen = {}

    class FakeAgent:
        async def run(self, messages):
            seen["prompt"] = [str(part) for message in messages for part in message.contents]
            # Tools run in a worker thread, as agent_framework runs sync tools.
            seen["reply"] = await asyncio.to_thread(
                work_context.save_meeting_request.func, attendee_name="Mei Tanaka"
            )
            return type("Response", (), {"text": "Saved it as a pending request."})()

    reply = asyncio.run(teams.answer(FakeAgent(), "Set up time with Mei", "f:activity-123"))

    assert reply == "Saved it as a pending request." and seen["reply"].startswith("Saved.")
    request_id, _ = work_context._meeting_keys("f:activity-123")
    saved = work_context._read_meeting(request_id)
    assert saved["source_activity_id"] == "f:activity-123"
    assert all("activity-123" not in text for text in seen["prompt"])
    assert "Nothing was saved" in work_context.save_meeting_request.func(attendee_name="Mei Tanaka"), "the ID is per turn"


# Meeting proposal cards ----------------------------------------------------------


class FakeAdapter(ChannelAdapter):
    """Records each activity the agent sends and the request's status at that moment."""

    def __init__(self, request_id=None):
        super().__init__()
        self.request_id = request_id
        self.sent = []

    async def send_activities(self, context, activities):
        for activity in activities:
            row = wc._read_meeting(self.request_id) if self.request_id else None
            self.sent.append((activity, row and row["status"]))
        return [None for _ in activities]

    async def update_activity(self, context, activity):
        assert activity.id == "card-1"
        self.sent.append((activity, None))

    async def delete_activity(self, context, reference):
        raise NotImplementedError


class FakeProactive:
    def __init__(self):
        self.sent = []

    async def send_activity(self, adapter, conversation, activity):
        self.sent.append(activity)


@pytest.fixture
def card_app(monkeypatch):
    """A real AgentApplication with the Teams handlers attached, driven one card action at a time."""
    monkeypatch.setattr(teams, "_app", None)
    monkeypatch.setattr(teams, "_proactive", None)
    app = AgentApplication(storage=MemoryStorage(), connection_manager=MagicMock(spec=Connections))
    teams.attach(app, agent=None)
    channel = {
        "channel_id": "msteams",
        "from_property": ChannelAccount(id="29:user"),
        "recipient": ChannelAccount(id="28:agent"),
        "conversation": ConversationAccount(id="a:personal-chat"),
        "service_url": "https://smba.trafficmanager.net/amer/",
    }

    def turn(activity, request_id):
        adapter = FakeAdapter(request_id)
        asyncio.run(app.on_turn(TurnContext(adapter, activity)))
        return adapter.sent

    def execute(verb, data, request_id=None, *, sender_id="29:user"):
        """Action.Execute arrives as an adaptiveCard/action invoke. Return (reply text, status at reply)."""
        value = {"action": {"type": "Action.Execute", "verb": verb, "data": data}, "trigger": "manual"}
        sender = {**channel, "from_property": ChannelAccount(id=sender_id)}
        ((response, status),) = turn(
            Activity(type="invoke", name="adaptiveCard/action", id="invoke-1", value=value, **sender), request_id
        )
        assert response.type == "invokeResponse" and response.value.status == 200
        if isinstance(response.value.body.get("value"), dict):
            assert response.value.body["type"] == teams.ADAPTIVE_CARD
        return response.value.body.get("value"), status

    def submit(data, request_id=None):
        """The Action.Submit fallback arrives as a message with a value and no text."""
        return [
            (activity.attachments[0].content if activity.attachments else activity.text, status)
            for activity, status in turn(Activity(type="message", id="msg-1", reply_to_id="card-1", value=data, **channel), request_id)
        ]

    def message(text):
        return [
            activity.attachments[0].content
            for activity, _ in turn(Activity(type="message", id="user-message", text=text, **channel), None)
            if activity.attachments
        ]

    return type("CardApp", (), {"execute": staticmethod(execute), "submit": staticmethod(submit), "message": staticmethod(message)})


@pytest.mark.parametrize(("path", "verb", "status"), [
    ("execute", approval_card.APPROVE_VERB, "approved"),
    ("submit", approval_card.REJECT_VERB, "rejected"),
])
def test_teams_delete_decisions_are_bound_to_the_personal_chat(backend, card_app, monkeypatch, path, verb, status):  # noqa: F811
    async def request_delete(_agent, _text, _activity_id):
        return json.loads(await crm_tools.delete_contact.func("ct-fabrikam-ana"))["message"]

    monkeypatch.setattr(teams, "answer", request_delete)
    monkeypatch.setattr(teams.Conversation, "from_turn_context", lambda _: _conversation())
    (card,) = card_app.message("Delete the Fabrikam contact Ana Silva.")
    button = next(action for action in card["actions"] if action["verb"] == verb)
    action_id = button["data"]["actionId"]
    assert approvals.get(action_id).status == "pending"
    assert store.get_record("contacts", "ct-fabrikam-ana")

    denied, _ = card_app.execute(approval_card.APPROVE_VERB, button["data"], sender_id="29:other")
    assert denied["body"][0]["text"] == approvals.MISSING
    assert approvals.get(action_id).status == "pending"
    if path == "execute":
        replacement, _ = card_app.execute(verb, button["data"])
    else:
        ((replacement, _),) = card_app.submit(button["fallback"]["data"])
    action = approvals.get(action_id)
    assert action.status == status and action.decided_by.startswith("teams:")
    assert replacement["body"][0]["text"] == action.result and "actions" not in replacement
    assert bool(store.get_record("contacts", "ct-fabrikam-ana")) == (status == "rejected")
    assert card_app.execute(verb, button["data"])[0] is None


def _proposed(calendar):  # noqa: F811
    request_id, dedupe_key = _pending()
    _scan_and_check(request_id)
    ((card, _),) = calendar.cards
    assert _request(request_id)["status"] == "proposed"
    return request_id, dedupe_key, card


def _dismiss_data(card):
    execute = card["actions"][1]
    return execute["verb"], execute["data"], execute["fallback"]["data"]


@pytest.mark.parametrize("path", ["execute", "submit"])
def test_card_dismissal_is_persisted_before_the_confirmation(backend, calendar, card_app, path):  # noqa: F811
    request_id, _, card = _proposed(calendar)
    verb, execute_data, submit_data = _dismiss_data(card)

    if path == "execute":
        replies = [card_app.execute(verb, execute_data, request_id)]
    else:
        replies = card_app.submit(submit_data, request_id)

    assert replies == [(teams.DISMISSED, "dismissed")], "dismissed is stored before the reply is sent"
    assert _request(request_id)["status"] == "dismissed"
    assert teams.load_history()[-1] == {"role": "assistant", "text": teams.DISMISSED}


def test_repeated_dismissals_change_nothing_and_send_no_confirmation(backend, calendar, card_app):  # noqa: F811
    request_id, _, card = _proposed(calendar)
    verb, execute_data, submit_data = _dismiss_data(card)
    assert card_app.execute(verb, execute_data, request_id) == (teams.DISMISSED, "dismissed")
    after_first = _request(request_id)
    history = teams.load_history()

    assert card_app.execute(verb, execute_data, request_id) == (None, "dismissed")
    assert card_app.submit(submit_data, request_id) == []
    assert _request(request_id) == after_first
    assert teams.load_history() == history


def test_card_action_for_an_unknown_request_changes_nothing(backend, calendar, card_app):  # noqa: F811
    request_id, _, card = _proposed(calendar)
    verb, _, _ = _dismiss_data(card)
    unknown = "meeting-" + "0" * 24
    ids = wc._meeting_ids()

    assert "couldn't find that meeting request" in card_app.execute(verb, {"requestId": unknown})[0]
    assert "couldn't find that meeting request" in card_app.submit({"action": verb, "requestId": unknown})[0][0]
    assert "missing its meeting request" in card_app.submit({"action": verb, "requestId": "acct-contoso"})[0][0]
    assert wc._read_meeting(unknown) is None and wc._meeting_ids() == ids
    assert _request(request_id)["status"] == "proposed"


def test_unsupported_card_actions_are_refused(backend, calendar, card_app):  # noqa: F811
    request_id, _, _ = _proposed(calendar)
    before = _request(request_id)

    reply, _ = card_app.execute("scheduleMeeting", {"requestId": request_id}, request_id)
    assert reply == "That card action isn't supported, so nothing changed."
    ((reply, _),) = card_app.submit({"action": "completeMeetingRequest", "requestId": request_id}, request_id)
    assert reply == "That card action isn't supported, so nothing changed."
    assert _request(request_id) == before


def test_meeting_proposal_tool_sends_an_adaptive_card_attachment(backend, calendar, monkeypatch):  # noqa: F811
    calendar.send_error = teams.TeamsNotConnected("No Teams chat yet.")
    request_id, dedupe_key = _pending()
    _scan_and_check(request_id)
    assert _request(request_id)["status"] == "pending"
    monkeypatch.setattr(teams, "send_card", REAL_SEND_CARD)
    proactive = FakeProactive()
    monkeypatch.setattr(teams, "_app", type("App", (), {"adapter": object()})())
    monkeypatch.setattr(teams, "_proactive", proactive)
    teams.save_conversation(_conversation())

    reply = asyncio.run(teams.send_meeting_proposal.func(request_id))

    assert "Nothing was scheduled" in reply
    ((activity,),) = [proactive.sent]
    (attachment,) = activity.attachments
    assert json.loads(reply)["adaptive_card"] == attachment.content
    assert attachment.content_type == "application/vnd.microsoft.card.adaptive"
    assert attachment.content["actions"][1]["data"] == {"requestId": request_id}
    open_url = attachment.content["actions"][0]
    assert set(open_url) == {"type", "title", "url"} and open_url["type"] == "Action.OpenUrl"
    assert open_url["url"].startswith(meeting_card.SCHEDULE_URL)
    assert _request(request_id)["status"] == "proposed", "opening the link doesn't confirm an invite"
    assert dedupe_key in wc.processed_keys()

    assert "already sent" in asyncio.run(teams.send_meeting_proposal.func(request_id))
    assert len(proactive.sent) == 1


def test_meeting_proposal_tool_requires_a_calendar_check(backend, calendar, monkeypatch):  # noqa: F811
    request_id, _ = _pending()

    reply = asyncio.run(teams.send_meeting_proposal.func(request_id))

    assert "check_meeting_request" in reply and calendar.cards == []
    assert _request(request_id)["status"] == "pending"


def test_meeting_proposal_tool_reports_teams_not_connected(backend, calendar, monkeypatch):  # noqa: F811
    calendar.send_error = teams.TeamsNotConnected("No Teams chat yet.")
    request_id, dedupe_key = _pending()
    _scan_and_check(request_id)
    before = _request(request_id)
    monkeypatch.setattr(teams, "send_card", REAL_SEND_CARD)

    monkeypatch.setattr(teams, "_app", None)
    reply = asyncio.run(teams.send_meeting_proposal.func(request_id))
    assert reply.startswith("Not sent: Teams isn't enabled in this process.")

    monkeypatch.setattr(teams, "_app", object())
    monkeypatch.setattr(teams, "_proactive", FakeProactive())
    reply = asyncio.run(teams.send_meeting_proposal.func(request_id))
    assert reply.startswith("Not sent: No Teams chat yet.")

    assert _request(request_id) == before and before["status"] == "pending"
    assert dedupe_key not in wc.processed_keys()

# Email draft cards ----------------------------------------------------------------


def _shown_draft(monkeypatch):
    draft_id = wc.save_email_draft.func("acct-contoso", ["Ana <ana@contoso.com>"], "Recap", "Thanks.", "meeting:sync").split()[2].rstrip(":")
    proactive = FakeProactive()
    monkeypatch.setattr(teams, "_app", type("App", (), {"adapter": object()})())
    monkeypatch.setattr(teams, "_proactive", proactive)
    teams.save_conversation(_conversation())
    reply = asyncio.run(teams.show_email_draft.func(draft_id))
    assert json.loads(reply)["message"] == "Email draft ready for review. No email was sent."
    ((attachment,),) = [activity.attachments for activity in proactive.sent]
    return draft_id, attachment.content


def test_show_email_draft_sends_a_review_card(backend, monkeypatch):  # noqa: F811
    draft_id, card = _shown_draft(monkeypatch)
    assert [action["title"] for action in card["actions"]] == ["Edit"]
    assert card["body"][2]["inlines"][0]["text"] == "Thanks." and draft_id not in json.dumps(card["body"])
    assert wc.read_draft(draft_id)["status"] == "draft"
    assert "No draft" in asyncio.run(teams.show_email_draft.func("draft-000000000000"))


@pytest.mark.parametrize("path", ["execute", "submit"])
def test_save_changes_updates_the_exact_draft_and_never_sends(backend, card_app, monkeypatch, path):  # noqa: F811
    draft_id, card = _shown_draft(monkeypatch)
    other = wc.save_email_draft.func("acct-contoso", ["Ben"], "Other", "Untouched.", "x").split()[2].rstrip(":")
    save = {
        "verb": email_card.SAVE_VERB, "data": {"draftId": draft_id},
        "fallback": {"data": {"action": email_card.SAVE_VERB, "draftId": draft_id}},
    }  # A card posted before Edit/Done was introduced.
    # Teams merges the card's input values into the action data.
    if path == "execute":
        replies = [card_app.execute(save["verb"], {**save["data"], "body": "Edited body."})]
    else:
        replies = card_app.submit({**save["fallback"]["data"], "body": "Edited body."})

    assert [reply for reply, _ in replies] == ["Saved your changes to the draft. Nothing was sent."]
    saved = wc.read_draft(draft_id)
    assert saved["body"] == "Edited body." and saved["updated_at"]
    assert saved["status"] == "draft" and not saved.get("closed_at")
    assert wc.read_draft(other)["body"] == "Untouched."


@pytest.mark.parametrize("path", ["execute", "submit"])
def test_discard_marks_the_draft_discarded_once(backend, card_app, monkeypatch, path):  # noqa: F811
    draft_id, card = _shown_draft(monkeypatch)
    discard = {
        "verb": email_card.DISCARD_VERB, "data": {"draftId": draft_id},
        "fallback": {"data": {"action": email_card.DISCARD_VERB, "draftId": draft_id}},
    }
    if path == "execute":
        assert card_app.execute(discard["verb"], discard["data"]) == (teams.DRAFT_DISCARDED, None)
        assert card_app.execute(discard["verb"], discard["data"]) == (None, None)
    else:
        assert card_app.submit(discard["fallback"]["data"]) == [(teams.DRAFT_DISCARDED, None)]
        assert card_app.submit(discard["fallback"]["data"]) == []
    assert wc.read_draft(draft_id)["status"] == "discarded"
    reply, _ = card_app.execute(email_card.SAVE_VERB, {"draftId": draft_id, "body": "Late edit"})
    assert "already discarded" in reply and wc.read_draft(draft_id)["body"] == "Thanks."


def test_draft_card_actions_reject_unknown_or_incomplete_drafts(backend, card_app):  # noqa: F811
    assert "couldn't find" in card_app.execute(email_card.SAVE_VERB, {"draftId": "draft-000000000000", "body": "x"})[0]
    assert "couldn't find" in card_app.execute(email_card.DISCARD_VERB, {"draftId": "draft-000000000000"})[0]
    assert "missing its email draft" in card_app.execute(email_card.DISCARD_VERB, {"draftId": "drafts"})[0]
    draft_id = wc.save_email_draft.func("acct-contoso", ["Ana"], "Recap", "Thanks.", "x").split()[2].rstrip(":")
    assert "didn't include" in card_app.execute(email_card.SAVE_VERB, {"draftId": draft_id})[0]
    assert "needs a body" in card_app.execute(email_card.SAVE_VERB, {"draftId": draft_id, "body": "  "})[0]
    assert "isn't supported" in card_app.execute("sendEmailDraft", {"draftId": draft_id})[0]
    assert wc.read_draft(draft_id)["body"] == "Thanks." and wc.read_draft(draft_id)["status"] == "draft"


@pytest.mark.parametrize("path", ["execute", "submit"])
def test_edit_done_replaces_card_and_persists_without_sending_email(backend, card_app, monkeypatch, path):  # noqa: F811
    draft_id, card = _shown_draft(monkeypatch)
    original = wc.read_draft(draft_id)

    def click(card, **inputs):
        action, = card["actions"]
        if path == "execute":
            return card_app.execute(action["verb"], {**action["data"], **inputs})[0]
        replies = card_app.submit({**action["fallback"]["data"], **inputs})
        assert len(replies) == 1
        return replies[0][0]

    editing = click(card)
    assert editing["body"][2]["items"][0]["value"] == "Thanks."
    assert editing["actions"][0]["title"] == "Done"
    assert wc.read_draft(draft_id) == original
    assert "needs a body" in click(editing, body="  ")
    assert wc.read_draft(draft_id) == original
    reading = click(editing, body='Updated "draft".\n\nSecond paragraph.')
    assert reading["body"][2]["inlines"][0]["text"] == 'Updated "draft".\n\nSecond paragraph.'
    saved = wc.read_draft(draft_id)
    assert saved["body"] == reading["body"][2]["inlines"][0]["text"]
    assert saved["status"] == "draft" and saved["updated_at"] and not saved.get("closed_at")
    assert click(reading)["body"][2]["items"][0]["value"] == saved["body"]


def test_web_still_gets_draft_card_without_a_teams_connection(backend, monkeypatch):  # noqa: F811
    draft_id = wc.save_email_draft.func("acct-contoso", ["Ana"], "Recap", "Thanks.", "x").split()[2].rstrip(":")
    monkeypatch.setattr(teams, "_app", None)
    reply = json.loads(asyncio.run(teams.show_email_draft.func(draft_id)))
    assert reply["adaptive_card"]["body"][2]["inlines"][0]["text"] == "Thanks."
    assert reply["message"].startswith("Not sent to Teams:")
