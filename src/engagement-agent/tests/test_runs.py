import asyncio
import json
from datetime import datetime, timedelta, timezone

import pytest
from agent_framework import (
    Agent,
    BaseChatClient,
    ChatMiddlewareLayer,
    ChatResponse,
    ChatResponseUpdate,
    Content,
    FunctionInvocationLayer,
    Message,
    ResponseStream,
    tool,
)

import crm_tools
import status_card
import teams
import work_context as wc
from engagement import azure_storage, runs, store
from test_crm_tools import backend  # noqa: F401


class ScriptedClient(FunctionInvocationLayer, ChatMiddlewareLayer, BaseChatClient):
    """A chat client that asks for `calls` tool calls, one per model turn, then answers."""

    def __init__(self, tool_name: str, calls: int, arguments: str = "{}"):
        super().__init__()
        self.tool_name, self.calls, self.made = tool_name, calls, 0
        self.arguments = arguments

    def _next(self) -> list[Content]:
        if self.made < self.calls:
            self.made += 1
            return [Content.from_function_call(call_id=f"call-{self.made}", name=self.tool_name, arguments=self.arguments)]
        return [Content.from_text("Done.")]

    def _inner_get_response(self, *, messages, stream, options, **kwargs):
        contents = self._next()
        if not stream:

            async def respond():
                return ChatResponse(messages=[Message("assistant", contents)])

            return respond()

        async def updates():
            yield ChatResponseUpdate(role="assistant", contents=contents)

        return ResponseStream(updates(), finalizer=ChatResponse.from_updates)


def _agent(calls: int, seen: list):
    @tool(approval_mode="never_require")
    def probe() -> str:
        """Record which run the tool sees."""
        seen.append(runs.current_run_id())
        return "ok"

    return Agent(client=ScriptedClient("probe", calls), tools=[probe], middleware=runs.middleware())


def test_teams_turn_is_recorded_and_tools_see_its_run(backend):  # noqa: F811
    seen = []
    with runs.triggered_by("teams", "activity-1"):
        response = asyncio.run(_agent(2, seen).run([Message("user", ["hi"])]))

    (run,) = runs.list_runs()
    assert response.text == "Done."
    assert (run.trigger, run.source_id, run.status, run.outcome) == ("teams", "activity-1", "succeeded", "sent")
    assert run.tool_calls == 2 and run.ended_at
    assert seen == [run.id, run.id], "tools read the run from context, not from the model"


def test_token_usage_is_accumulated_and_persisted(backend):  # noqa: F811
    run = runs.start()
    runs.record_usage(run.id, {"input_tokens": 120, "cached_tokens": 24, "output_tokens": 18})
    runs.record_usage(run.id, {"input_tokens": 20, "cached_tokens": 0, "output_tokens": 5})
    runs.finish(run.id, "succeeded")

    saved = runs.get_run(run.id)
    assert saved is not None
    assert (saved.input_tokens, saved.cached_tokens, saved.output_tokens) == (140, 24, 23)


def test_delete_request_defers_the_agent_run(backend):  # noqa: F811
    client = ScriptedClient("delete_contact", 2, '{"contact_id":"ct-fabrikam-ana"}')
    agent = Agent(client=client, tools=[crm_tools.delete_contact], middleware=runs.middleware())

    async def consume():
        return [update async for update in agent.run([Message("user", ["Delete that contact."])], stream=True)]

    contents = [content for update in asyncio.run(consume()) for content in update.contents]
    cards = [c.result for c in contents if c.type == "function_result" and "adaptive_card" in str(c.result)]

    (run,) = runs.list_runs()
    assert len(cards) == 1
    assert (run.status, run.outcome, run.tool_calls) == ("succeeded", "deferred", 1)
    assert store.get_record("contacts", "ct-fabrikam-ana")


def test_streaming_run_is_finished_when_the_stream_ends(backend):  # noqa: F811
    seen = []

    async def consume():
        stream = _agent(1, seen).run([Message("user", ["hi"])], stream=True)
        return [update async for update in stream]

    asyncio.run(consume())

    (run,) = runs.list_runs()
    assert (run.trigger, run.status, run.outcome, run.tool_calls) == ("responses", "succeeded", "silent", 1)
    assert seen == [run.id]


def test_tool_calls_past_the_limit_get_the_limit_message_and_cap_the_run(backend, monkeypatch):  # noqa: F811
    monkeypatch.setenv("RUN_MAX_TOOL_CALLS", "3")
    seen = []

    asyncio.run(_agent(3 + runs.OVER_LIMIT_GRACE + 5, seen).run([Message("user", ["loop"])]))

    (run,) = runs.list_runs()
    assert run.status == "capped"
    assert len(seen) == 3, "calls past the limit don't run the tool"
    assert run.tool_calls == 3 + runs.OVER_LIMIT_GRACE + 1, "the run ends after the grace calls"


def test_a_failed_run_is_recorded_with_its_error(backend):  # noqa: F811
    class Broken(ScriptedClient):
        def _inner_get_response(self, **kwargs):
            raise RuntimeError("model unavailable")

    agent = Agent(client=Broken("probe", 0), middleware=runs.middleware())
    with pytest.raises(RuntimeError):
        asyncio.run(agent.run([Message("user", ["hi"])]))

    (run,) = runs.list_runs()
    assert run.status == "failed" and "model unavailable" in run.error


# Effects -----------------------------------------------------------------------


def test_once_runs_the_action_once_per_key(backend):  # noqa: F811
    calls = []

    async def action():
        calls.append(1)
        return "sent"

    assert asyncio.run(runs.once("review-card:2026-12-14", action)) == "sent"
    assert asyncio.run(runs.once("review-card:2026-12-14", action, done="already")) == "already"
    assert asyncio.run(runs.once("review-card:2026-12-15", action)) == "sent"
    assert len(calls) == 2


def test_a_fresh_started_key_is_busy_and_a_stale_one_is_claimed_again(backend, monkeypatch):  # noqa: F811
    first = runs.claim("reply:activity-1")
    assert first.status == "claimed"
    assert runs.claim("reply:activity-1").status == "busy", "another run is doing it right now"

    later = datetime.now(timezone.utc) + runs.stale_after() + timedelta(seconds=1)
    monkeypatch.setattr(runs, "_is_stale", lambda started_at: datetime.fromisoformat(started_at) < later - runs.stale_after())
    again = runs.claim("reply:activity-1")
    assert again.status == "claimed", "a run that stopped mid-effect doesn't block it forever"
    runs.complete(again, "sent")
    assert runs.claim("reply:activity-1").status == "done"


def test_a_failed_effect_releases_its_key(backend):  # noqa: F811
    async def fail():
        raise teams.TeamsNotConnected("No Teams chat yet.")

    with pytest.raises(teams.TeamsNotConnected):
        asyncio.run(runs.once("status-card:x", fail))
    assert runs.claim("status-card:x").status == "claimed"


def test_redelivered_teams_message_gets_one_reply(backend):  # noqa: F811
    sent, runs_started = [], []

    class Context:
        activity = type("Activity", (), {"id": "f:activity-9"})()

        async def send_activity(self, activity):
            sent.append(activity)

    class FakeAgent:
        async def run(self, messages):
            runs_started.append(1)
            return type("Response", (), {"text": "Here's the plan."})()

    asyncio.run(teams.reply_once(Context(), FakeAgent(), "plan?"))
    asyncio.run(teams.reply_once(Context(), FakeAgent(), "plan?"))

    assert runs_started == [1] and sent[-1] == "Here's the plan."
    assert sum(1 for item in sent if item == "Here's the plan.") == 1


def test_a_retried_routine_sends_the_daily_card_once(backend, monkeypatch):  # noqa: F811
    sent = []

    async def send(card, summary):
        sent.append(summary)

    monkeypatch.setattr(teams, "send_card", send)
    args = {"title": "Daily review, Monday, December 14", "summary": "One needs attention.", "send_to_teams": True,
            "customers": [{"name": "Contoso", "status": "attention", "summary": "Blocked.", "next_action": "Call."}]}

    first = json.loads(asyncio.run(status_card.show_status_update.func(**args)))
    # A retry is a new model run, so the title usually differs.
    retry = {**args, "title": "Daily review: December 14"}
    second = json.loads(asyncio.run(status_card.show_status_update.func(**retry)))

    assert sent == ["One needs attention."]
    assert first["message"] == "One needs attention." and second["message"] == status_card.ALREADY_SENT_TODAY
    assert second["adaptive_card"]["body"][0]["text"] == "Daily review: December 14", "the web still gets the card"


def test_work_scan_saves_a_follow_up_once_per_source(backend, monkeypatch):  # noqa: F811
    monkeypatch.setattr(wc, "_unchecked_meetings", lambda: [])
    args = ("acct-contoso", "Send the security questionnaire", "Ana", "2026-12-20", "meeting:security:2026-12-14",
            "Ana said she'd send it Friday.")

    first = wc.add_follow_up_from_work_context.func(*args)
    second = wc.add_follow_up_from_work_context.func(*args)

    assert first.startswith("Saved follow-up") and "already handled" in second
    assert int(wc._read(wc.STATE_ROW)["created_this_scan"]) == 1


# Shared rows ---------------------------------------------------------------------


def test_update_with_etag_retries_and_keeps_both_history_changes(backend, monkeypatch):  # noqa: F811
    if backend != "azure":
        pytest.skip("ETags exist only in Azure Tables; the local file uses a lock.")
    monkeypatch.setattr(azure_storage.time, "sleep", lambda seconds: None)
    teams.append_history(("user", "first"))
    original = azure_storage.update_with_etag
    interrupted = []

    def racing(name, row_key, change, attempts=5):
        def change_with_a_concurrent_writer(row):
            if not interrupted:
                interrupted.append(1)
                original(name, row_key, lambda current: {"history": json.dumps(
                    [*json.loads(current["history"]), {"role": "assistant", "text": "from another run"}])})
            return change(row)

        return original(name, row_key, change_with_a_concurrent_writer, attempts)

    monkeypatch.setattr(azure_storage, "update_with_etag", racing)
    teams.append_history(("user", "second"))

    assert [item["text"] for item in teams.load_history()] == ["first", "from another run", "second"]


def test_update_with_etag_gives_up_when_the_row_keeps_changing(backend, monkeypatch):  # noqa: F811
    if backend != "azure":
        pytest.skip("ETags exist only in Azure Tables.")
    monkeypatch.setattr(azure_storage.time, "sleep", lambda seconds: None)
    azure_storage.merge_entity("teams", "owner", {"history": "[]"})
    table = azure_storage.table_service().get_table_client("teams")

    def change(row):
        table.upsert_entity({"PartitionKey": "default", "RowKey": "owner", "touched": True}, mode=None)
        return {"history": "[]"}

    with pytest.raises(azure_storage.ConflictError):
        azure_storage.update_with_etag("teams", "owner", change, attempts=3)
