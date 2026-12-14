import asyncio
import json
import shutil
from datetime import datetime, timedelta, timezone
from types import SimpleNamespace

import pytest
import work_context as wc
from engagement import azure_storage, state, store
import helpers
from test_azure_storage import FakeTableService
from test_crm_tools import backend  # noqa: F401

TOOLBOX = "https://example.invalid/api/projects/p/toolboxes/work-tools/mcp?api-version=v1"


@pytest.fixture
def connected(monkeypatch):
    monkeypatch.setenv("WORKIQ_TOOLBOX_ENDPOINT", TOOLBOX)


def _open_ids(account_id):
    return {f.id for f in state.get_store().list_open() if f.account_id == account_id}


def test_scan_stops_when_work_iq_is_not_connected(backend, monkeypatch):  # noqa: F811
    monkeypatch.delenv("WORKIQ_TOOLBOX_ENDPOINT", raising=False)
    assert "Stop the scan" in wc.start_work_scan.func()


def test_scan_window_moves_forward_and_remembers_source_keys(backend, connected):  # noqa: F811
    first = json.loads(wc.start_work_scan.func())
    assert first["handled_source_keys"] == []
    assert any(a["id"] == "acct-adventure-works" for a in first["accounts"])

    wc.finish_work_scan.func(["meeting:qbr:2026-12-09", "mail:renewal:2026-12-09"])
    second = json.loads(wc.start_work_scan.func())
    assert second["window"]["since"] == first["window"]["until"]
    assert second["handled_source_keys"] == ["meeting:qbr:2026-12-09", "mail:renewal:2026-12-09"]


def test_follow_up_from_work_context_needs_evidence_skips_handled_keys_and_is_capped(backend, connected, monkeypatch):  # noqa: F811
    monkeypatch.setenv("WORK_SCAN_MAX_FOLLOW_UPS", "1")
    wc.start_work_scan.func()
    args = ("acct-adventure-works", "Send the recovery plan", "Sam Rivera", "2026-12-15")

    assert "needs a description, owner, and evidence" in wc.add_follow_up_from_work_context.func(*args, "chat:a", " ")
    before = _open_ids("acct-adventure-works")
    reply = wc.add_follow_up_from_work_context.func(*args, "chat:a", "Sam: I'll send the plan Monday.")
    (new_id,) = _open_ids("acct-adventure-works") - before
    assert new_id in reply
    notes = [n for n in store.list_records("followupnotes") if n["followup_id"] == new_id]
    assert "chat:a" in notes[0]["body"]

    assert "maximum" in wc.add_follow_up_from_work_context.func(*args, "chat:b", "Sam said so.")
    wc.finish_work_scan.func(["chat:a"])
    assert "already handled" in wc.add_follow_up_from_work_context.func(*args, "chat:a", "Sam said so.")


def test_follow_up_completed_from_work_context_records_the_evidence(backend):  # noqa: F811
    saved = state.get_store().add("fup-test", "acct-fabrikam", "Get the questionnaire", "Jordan", "2026-12-14")
    assert "needs evidence" in wc.complete_follow_up_from_work_context.func(saved.id, "mail:q", "")
    assert "is done" in wc.complete_follow_up_from_work_context.func(saved.id, "mail:q", "Fabrikam sent it back.")
    assert state.get_store().get(saved.id).status == "done"
    assert "No open follow-up" in wc.complete_follow_up_from_work_context.func(saved.id, "mail:q", "again")


def test_email_drafts_are_saved_listed_and_closed(backend):  # noqa: F811
    reply = wc.save_email_draft.func("acct-contoso", ["Ana"], "Recap", "Thanks for today.", "meeting:sync")
    draft_id = reply.split()[2].rstrip(":")
    drafts = json.loads(wc.list_email_drafts.func())
    assert [d["id"] for d in drafts] == [draft_id]
    assert drafts[0]["to"] == ["Ana"]

    assert "is discarded" in wc.close_email_draft.func(draft_id, "discarded")
    assert json.loads(wc.list_email_drafts.func()) == []
    assert "Unknown account" in wc.save_email_draft.func("acct-nope", ["Ana"], "Hi", "Body", "x")


def _draft(to=("Ana <ana@contoso.com>",), subject="Recap", body="Thanks for today."):
    reply = wc.save_email_draft.func("acct-contoso", list(to), subject, body, "meeting:sync")
    return reply.split()[2].rstrip(":")


def test_update_email_draft_persists_edits_without_sending(backend, tmp_path, monkeypatch):  # noqa: F811
    draft_id = _draft()
    reply = wc.update_email_draft.func(draft_id, ["Ana <ana@contoso.com>", "Ben"], "Recap v2", "  New body.  ")
    assert reply == "Saved your changes to the draft. Nothing was sent."

    _reopen(backend, tmp_path, monkeypatch)
    saved = wc.read_draft(draft_id)
    assert (saved["to"], saved["subject"], saved["body"]) == (["Ana <ana@contoso.com>", "Ben"], "Recap v2", "New body.")
    assert saved["updated_at"] and saved["status"] == "draft" and not saved.get("closed_at")
    assert [d["id"] for d in json.loads(wc.list_email_drafts.func())] == [draft_id]


@pytest.mark.parametrize(
    "to, subject, body",
    [([], "Recap", "Body"), (["ana@"], "Recap", "Body"), (["Ana"], " ", "Body"), (["Ana"], "A\nB", "Body"), (["Ana"], "Recap", "  ")],
)
def test_update_email_draft_rejects_invalid_details(backend, to, subject, body):  # noqa: F811
    draft_id = _draft()
    before = wc.read_draft(draft_id)
    assert "Nothing changed" in wc.update_email_draft.func(draft_id, to, subject, body)
    assert wc.read_draft(draft_id) == before


def test_unknown_or_closed_drafts_are_not_edited_or_discarded(backend):  # noqa: F811
    assert "No open draft" in wc.update_email_draft.func("draft-000000000000", ["Ana"], "Hi", "Body")
    assert wc.discard_draft("drafts") == "missing"  # the index row isn't a draft
    assert wc.edit_draft("drafts", body="x")[0] == "missing"
    assert wc.read_draft("drafts") is None

    draft_id = _draft()
    wc.close_email_draft.func(draft_id, "sent")
    assert wc.edit_draft(draft_id, body="Changed")[0] == "closed"
    assert wc.discard_draft(draft_id) == "closed"
    assert wc.read_draft(draft_id)["status"] == "sent" and wc.read_draft(draft_id)["body"] == "Thanks for today."


def test_discarded_draft_stays_discarded_in_a_fresh_store(backend, tmp_path, monkeypatch):  # noqa: F811
    draft_id = _draft()
    assert wc.discard_draft(draft_id) == "discarded"
    assert wc.discard_draft(draft_id) == "already_discarded"
    _reopen(backend, tmp_path, monkeypatch)
    assert wc.read_draft(draft_id)["status"] == "discarded"
    assert json.loads(wc.list_email_drafts.func()) == []
    assert wc.edit_draft(draft_id, body="Back again")[0] == "closed"


def test_ask_work_iq_without_a_toolbox_says_it_is_not_connected(monkeypatch):
    monkeypatch.delenv("WORKIQ_TOOLBOX_ENDPOINT", raising=False)
    assert "isn't connected" in asyncio.run(wc.ask_work_iq.func("What did Contoso ask for?"))


def test_ask_work_iq_returns_a_consent_link_instead_of_failing(monkeypatch):
    monkeypatch.setenv("WORKIQ_TOOLBOX_ENDPOINT", TOOLBOX)

    async def needs_consent(question):
        raise RuntimeError('CONSENT_REQUIRED: open https://consent.example/start?x=1 to continue')

    monkeypatch.setattr(wc, "_ask", needs_consent)
    reply = asyncio.run(wc.ask_work_iq.func("What did Contoso ask for?"))
    assert "https://consent.example/start?x=1" in reply


def test_ask_tool_uses_the_servers_question_parameter():
    tools = [
        SimpleNamespace(name="retrieve", inputSchema={"properties": {"query": {"type": "string"}}}),
        SimpleNamespace(name="ask", inputSchema={"properties": {"q": {"type": "string"}}, "required": ["q"]}),
    ]
    assert wc._ask_tool(tools) == ("ask", "q")


def test_source_key_ignores_title_punctuation_and_case():
    left = wc.ScanItem(area="meeting", title="QBR: Launch!", occurred_on="2026-12-10",
                       participants=["Sam Rivera", "Ana Lee"])
    right = wc.ScanItem(area="meeting", title="qbr launch", occurred_on="2026-12-10",
                        participants=["Ana Lee", "Sam Rivera"])
    assert wc._source_key(left) == wc._source_key(right)


@pytest.mark.parametrize("backend", ["local"], indirect=True)
def test_durable_scan_resumes_after_an_item_failure(backend, connected, monkeypatch):  # noqa: F811
    items = wc.ScanItems(items=[
        wc.ScanItem(area="email", title="Recovery plan", occurred_on="2026-12-10",
                    account_id="acct-contoso", commitment="Send the recovery plan",
                    owner="Sam Rivera", due="2026-12-15", evidence="Sam: I will send the plan."),
        wc.ScanItem(area="meeting", title="Launch review", occurred_on="2026-12-11",
                    account_id="acct-fabrikam", commitment="Share the checklist",
                    owner="Jordan Lee", due="2026-12-16", evidence="Jordan: I will share the checklist."),
    ])
    monkeypatch.setattr(wc, "_scan_client", object())
    monkeypatch.setattr(wc, "_open_meetings", lambda: [])
    monkeypatch.setattr(wc, "_ask", lambda _question: asyncio.sleep(0, result="Customer activity"))
    monkeypatch.setattr(helpers, "extractor_configured", lambda: True)
    monkeypatch.setattr(helpers, "extract_items", lambda *_args: asyncio.sleep(
        0, result=SimpleNamespace(structured_output=items)
    ))
    original = wc._apply_scan_item
    calls = 0

    def fail_after_one(scan_id, item, source_key):
        nonlocal calls
        calls += 1
        if calls == 2:
            raise RuntimeError("injected crash")
        return original(scan_id, item, source_key)

    monkeypatch.setattr(wc, "_apply_scan_item", fail_after_one)
    with pytest.raises(RuntimeError, match="injected crash"):
        asyncio.run(wc.run_work_scan.func("scan-test"))
    monkeypatch.setattr(wc, "_apply_scan_item", original)

    result = asyncio.run(wc.run_work_scan.func("scan-test"))
    assert "2 follow-up(s) created" in result
    assert len(_open_ids("acct-contoso")) == 1
    assert len(_open_ids("acct-fabrikam")) == 1
    assert wc._scan_read("scan-test")["phase"] == "done"

# Pending meeting requests ---------------------------------------------------

NOW = datetime(2026, 12, 11, 15, 0, tzinfo=timezone.utc)  # Friday, 10:00 in New York


@pytest.fixture
def frozen(monkeypatch):
    monkeypatch.setattr(wc, "_now", lambda: NOW)


def _save(activity_id, **details):
    with wc.source_activity(activity_id):
        return wc.save_meeting_request.func(**details)


def _requests(include_closed=False):
    return json.loads(wc.list_meeting_requests.func(include_closed))


def _reopen(backend_name, tmp_path, monkeypatch):
    """Point the agent at a fresh copy of the stored data, as a new process would see it."""
    if backend_name == "local":
        fresh = tmp_path / "fresh-data"
        shutil.copytree(store.data_root(), fresh)
        monkeypatch.setenv("ENGAGEMENT_DATA_ROOT", str(fresh))
        return
    old = azure_storage.table_service()
    tables = FakeTableService()
    for name, table in old.tables.items():
        # Azure Tables drops null properties on write; mirror that.
        tables.get_table_client(name).rows = {
            key: {k: v for k, v in row.items() if v is not None} for key, row in table.rows.items()
        }
    monkeypatch.setattr(azure_storage, "table_service", lambda: tables)


def test_meeting_request_is_saved_with_resolved_details(backend, frozen):  # noqa: F811
    reply = _save(
        "1765465200000",
        account_id="acct-contoso",
        attendee_name="Mei Tanaka",
        attendee_role="the account lead",
        subject="Renewal plan",
        start_date="tomorrow",
        start_time="14:00",
        time_zone="America/New_York",
        duration_minutes=30,
    )

    request_id, dedupe_key = wc._meeting_keys("1765465200000")
    assert reply.startswith("Saved.") and "Still needed" not in reply
    assert "No calendar event was created." in reply
    (saved,) = _requests()
    assert saved == {
        "id": request_id,
        "source_activity_id": "1765465200000",
        "dedupe_key": dedupe_key,
        "account_id": "acct-contoso",
        "account_name": next(a.name for a in store.load().accounts if a.id == "acct-contoso"),
        "attendee_name": "Mei Tanaka",
        "attendee_email": None,
        "attendee_role": "the account lead",
        "subject": "Renewal plan",
        "start_at": "2026-12-12T19:00:00+00:00",
        "time_zone": "America/New_York",
        "duration_minutes": 30,
        "status": "pending",
        "created_at": saved["created_at"],
        "updated_at": saved["created_at"],
        "last_checked_at": None,
        "proposed_at": None,
        "clarification": None,
        "clarification_asked_at": None,
        "calendar_clear_at": None,
        "missing": [],
    }
    assert request_id.startswith("meeting-") and "1765465200000" not in request_id
    assert wc._meeting_ids() == [request_id]


def test_redelivered_activity_does_not_create_a_second_request(backend, frozen):  # noqa: F811
    _save("activity-1", attendee_name="Mei Tanaka", subject="Renewal plan")
    reply = _save("activity-1", attendee_name="Someone Else", subject="Different words")

    assert "already saved" in reply
    (saved,) = _requests()
    assert (saved["attendee_name"], saved["subject"]) == ("Mei Tanaka", "Renewal plan")
    assert wc._meeting_ids() == [saved["id"]]

    _save("activity-2", attendee_name="Mei Tanaka", subject="Renewal plan")
    assert len(_requests()) == 2, "the same words in a new activity are a new request"


def test_missing_attendee_and_time_details_stay_pending(backend, frozen):  # noqa: F811
    reply = _save("activity-1", attendee_role="the account lead", start_date="tomorrow", start_time="14:00")

    (saved,) = _requests()
    assert saved["status"] == "pending"
    assert (saved["attendee_name"], saved["attendee_email"], saved["time_zone"], saved["start_at"]) == (None,) * 4
    assert saved["missing"] == ["attendee", "time zone", "date and time"]
    assert "Ask the user one question about the attendee." in reply

    reply = wc.update_meeting_request.func(
        saved["id"], start_date="next tuesday", start_time="14:00", time_zone="America/New_York", status="proposed"
    )
    assert "couldn't be resolved" in reply and "can't be marked proposed" in reply
    (saved,) = _requests()
    assert (saved["start_at"], saved["status"], saved["time_zone"]) == (None, "pending", "America/New_York")

    wc.update_meeting_request.func(saved["id"], start_date="tuesday", start_time="14:00", attendee_email="mei@contoso.com")
    (saved,) = _requests()
    assert saved["start_at"] == "2026-12-15T19:00:00+00:00"
    assert saved["missing"] == [] and saved["last_checked_at"]


def test_meeting_request_is_not_saved_without_a_teams_activity(backend, frozen):  # noqa: F811
    reply = wc.save_meeting_request.func(attendee_name="Mei Tanaka")
    assert "Nothing was saved" in reply
    assert _requests(include_closed=True) == []


def test_meeting_request_loads_from_a_fresh_store(backend, frozen, tmp_path, monkeypatch):  # noqa: F811
    _save("activity-1", account_id="acct-fabrikam", attendee_role="the account lead")
    (before,) = _requests()

    _reopen(backend, tmp_path, monkeypatch)

    assert _requests() == [before]
    assert before["attendee_name"] is None and before["start_at"] is None
    assert "dismissed" in wc.dismiss_meeting_request.func(before["id"])
    assert _requests() == []
    assert _requests(include_closed=True)[0]["status"] == "dismissed"


# Work scan reconciliation of meeting requests ---------------------------------

START_LOCAL = "2026-12-12T14:00:00-05:00"  # Saturday 14:00 in New York, "tomorrow" from NOW
MEI = "mei@contoso.example.com"


@pytest.fixture
def calendar(monkeypatch, connected, frozen):
    """Fake Work IQ answers and Teams cards. Set calendar.answer to an answer string or an exception."""
    import teams

    fake = SimpleNamespace(answer="NONE", questions=[], cards=[], send_error=None)

    async def ask(question):
        fake.questions.append(question)
        if isinstance(fake.answer, Exception):
            raise fake.answer
        return fake.answer

    async def send_card(card, summary):
        if fake.send_error:
            raise fake.send_error
        fake.cards.append((card, summary))

    monkeypatch.setattr(wc, "_ask", ask)
    monkeypatch.setattr(teams, "send_card", send_card)
    monkeypatch.delenv("MEETING_PROPOSAL_RETRY_HOURS", raising=False)
    return fake


def _pending(activity_id="activity-1", **details):
    details = {
        "account_id": "acct-contoso",
        "attendee_name": "Mei Tanaka",
        "subject": "Renewal plan",
        "start_date": "tomorrow",
        "start_time": "14:00",
        "time_zone": "America/New_York",
        "duration_minutes": 30,
    } | details
    _save(activity_id, **details)
    return wc._meeting_keys(activity_id)


def _scan_and_check(request_id):
    scan = json.loads(wc.start_work_scan.func())
    assert request_id in [r["id"] for r in scan["meeting_requests"]]
    return asyncio.run(wc.check_meeting_request.func(request_id))


def _request(request_id):
    return wc._read_meeting(request_id)


def test_matching_calendar_event_completes_the_request(backend, calendar):  # noqa: F811
    request_id, dedupe_key = _pending()
    calendar.answer = f"Contoso renewal plan | {START_LOCAL} | {MEI}, avery@example.com"

    reply = _scan_and_check(request_id)

    assert "completed" in reply
    saved = _request(request_id)
    assert (saved["status"], saved["attendee_email"]) == ("completed", MEI)
    assert dedupe_key in wc.processed_keys()
    assert calendar.cards == []
    (question,) = calendar.questions
    assert MEI in question and "Renewal plan" in question and "2026-12-12T14:00-05:00" in question


def test_two_events_matching_subject_time_and_attendee_are_ambiguous(backend, calendar):  # noqa: F811
    request_id, _ = _pending()
    calendar.answer = f"Renewal plan | {START_LOCAL} | {MEI}\nRenewal plan review | {START_LOCAL} | {MEI}"

    assert "Ask the user once" in _scan_and_check(request_id)
    assert _request(request_id)["status"] == "pending"


def test_event_cannot_complete_a_request_without_a_subject(backend, calendar):  # noqa: F811
    request_id, dedupe_key = _pending(subject=None)
    calendar.answer = f"Anything | {START_LOCAL} | {MEI}"

    assert "Ask the user once" in _scan_and_check(request_id)
    assert _request(request_id)["status"] == "pending" and dedupe_key not in wc.processed_keys()


@pytest.mark.parametrize(
    "answer",
    [
        f"Renewal plan | 2026-12-12T16:00:00-05:00 | {MEI}",  # same attendee, different time
        f"Weekly support sync | {START_LOCAL} | {MEI}",  # same attendee and time, different subject
        f"Sync | {START_LOCAL} | {MEI}\nRenewal | {START_LOCAL} | {MEI}",  # no title covers the whole subject
        "I think there might be something on Saturday.",  # not in the requested format
    ],
)
def test_ambiguous_calendar_answer_stays_pending_and_asks_once(backend, calendar, answer):  # noqa: F811
    request_id, dedupe_key = _pending()
    calendar.answer = answer

    reply = _scan_and_check(request_id)

    assert "Ask the user once" in reply and "already set up?" in reply
    saved = _request(request_id)
    assert saved["status"] == "pending" and saved["clarification"]
    assert calendar.cards == [] and dedupe_key not in wc.processed_keys()

    reply = _scan_and_check(request_id)
    assert "Don't ask again" in reply and len(calendar.questions) == 1

    wc.update_meeting_request.func(request_id, start_time="16:00")
    assert _request(request_id)["clarification"] is None


@pytest.mark.parametrize(
    ("details", "asks_about"),
    [
        ({"attendee_name": None, "attendee_role": "the account lead"}, "Who is the account lead at Contoso?"),
        ({"attendee_name": "Mei"}, "What is Mei's email address at Contoso?"),
        ({"time_zone": None}, "Which time zone"),
    ],
)
def test_unresolved_details_ask_one_question_without_checking_the_calendar(backend, calendar, details, asks_about):  # noqa: F811
    request_id, _ = _pending(**details)

    reply = _scan_and_check(request_id)

    assert asks_about in reply
    saved = _request(request_id)
    assert saved["status"] == "pending" and saved["clarification"] in reply
    if "time_zone" not in details:
        assert saved["attendee_email"] is None
    assert calendar.questions == [] and calendar.cards == []


def test_attendee_role_resolves_only_from_an_exact_crm_contact_role(backend, calendar):  # noqa: F811
    request_id, _ = _pending(attendee_name=None, attendee_role="the VP Support")

    _scan_and_check(request_id)

    saved = _request(request_id)
    assert (saved["attendee_name"], saved["attendee_email"]) == ("Mei Tanaka", MEI)


def test_no_event_sends_one_proposal_card(backend, calendar):  # noqa: F811
    request_id, dedupe_key = _pending()

    reply = _scan_and_check(request_id)

    assert "proposal card was sent" in reply
    saved = _request(request_id)
    assert (saved["status"], saved["proposed_at"]) == ("proposed", NOW.isoformat(timespec="seconds"))
    assert dedupe_key in wc.processed_keys()
    ((card, summary),) = calendar.cards
    assert json.loads(reply) == {
        "message": "No matching event. A proposal card was sent to the user; don't repeat it. Nothing was scheduled.",
        "adaptive_card": card,
    }, "the web chat renders the card sent to Teams"
    text = json.dumps(card)
    assert "Nothing has been scheduled" in text and "Saturday, December 12 at 2:00 PM" in text
    assert "attendees=mei%40contoso.example.com" in card["actions"][0]["url"]
    assert "Nothing was scheduled" in summary and request_id not in json.dumps(card["body"])


def test_failed_card_send_keeps_the_request_pending(backend, calendar):  # noqa: F811
    import teams

    request_id, dedupe_key = _pending()
    calendar.send_error = teams.TeamsNotConnected("No Teams chat yet.")

    reply = _scan_and_check(request_id)

    assert reply.startswith("Not sent: No Teams chat yet.")
    assert _request(request_id)["status"] == "pending" and dedupe_key not in wc.processed_keys()


def test_repeated_scans_do_not_resend_a_proposal(backend, calendar, monkeypatch):  # noqa: F811
    request_id, _ = _pending()
    _scan_and_check(request_id)

    reply = _scan_and_check(request_id)
    assert "Don't send another" in reply and len(calendar.cards) == 1

    monkeypatch.setenv("MEETING_PROPOSAL_RETRY_HOURS", "4")
    monkeypatch.setattr(wc, "_now", lambda: NOW + timedelta(hours=3))
    _scan_and_check(request_id)
    assert len(calendar.cards) == 1, "the retry interval hasn't passed"

    monkeypatch.setattr(wc, "_now", lambda: NOW + timedelta(hours=5))
    _scan_and_check(request_id)
    assert len(calendar.cards) == 2

    monkeypatch.delenv("MEETING_PROPOSAL_RETRY_HOURS")
    wc.update_meeting_request.func(request_id, status="pending")  # the user asked again
    _scan_and_check(request_id)
    assert len(calendar.cards) == 3


def test_work_iq_consent_error_leaves_the_request_and_processed_keys_alone(backend, calendar):  # noqa: F811
    request_id, dedupe_key = _pending()
    before = _request(request_id)
    calendar.answer = RuntimeError("CONSENT_REQUIRED: open https://consent.example/start to continue")

    reply = _scan_and_check(request_id)

    assert "https://consent.example/start" in reply and "Stop the scan" in reply
    assert _request(request_id) == before
    assert "Reconcile meeting requests first" in wc.add_follow_up_from_work_context.func(
        "acct-contoso", "Send pricing", "Avery Chen", "2026-12-20", "mail:pricing:2026-12-11", "Avery said so."
    )
    wc.finish_work_scan.func([dedupe_key, "mail:pricing:2026-12-11"])
    assert dedupe_key not in wc.processed_keys() and "mail:pricing:2026-12-11" in wc.processed_keys()
    assert calendar.cards == []


def test_pending_clarification_survives_a_fresh_store(backend, calendar, tmp_path, monkeypatch):  # noqa: F811
    request_id, _ = _pending(attendee_name=None, attendee_role="the account lead")
    _scan_and_check(request_id)
    before = _request(request_id)

    _reopen(backend, tmp_path, monkeypatch)

    assert _request(request_id) == before and before["status"] == "pending"
    assert "Don't ask again" in _scan_and_check(request_id)
    assert calendar.questions == [] and calendar.cards == []


def test_proposal_without_a_subject_asks_instead_of_sending_a_card(backend, calendar):  # noqa: F811
    request_id, dedupe_key = _pending(subject=None)

    reply = _scan_and_check(request_id)

    assert "What should the meeting with Mei Tanaka be about?" in reply
    assert calendar.cards == [] and dedupe_key not in wc.processed_keys()
    assert _request(request_id)["status"] == "pending"
