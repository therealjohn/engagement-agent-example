import asyncio
from datetime import datetime, timedelta, timezone
from zoneinfo import ZoneInfo

import pytest
from agent_framework import Agent, Message, tool
from azure.ai.agentserver.responses.store._memory import InMemoryResponseProvider
from httpx import ASGITransport, AsyncClient

import timer_tools
from engagement import approvals, azure_storage, inbox, runs, store
from main import Host
from test_azure_storage import FakeTableService
from test_runs import ScriptedClient

NOW = datetime(2026, 12, 14, 15, tzinfo=timezone.utc)
HOLDER = "run-" + "0" * 32


@pytest.fixture
def tables(monkeypatch):
    service = FakeTableService()
    monkeypatch.setattr(azure_storage, "table_service", lambda: service)
    monkeypatch.setenv("ENGAGEMENT_STORAGE", "azure")
    monkeypatch.setenv("ENGAGEMENT_QUEUE_ENDPOINT", "https://example.queue.core.windows.net")
    monkeypatch.setattr(inbox, "now", lambda: NOW)
    return service


def _hold(*, scope="follow_up", minutes=6):
    assert inbox.insert(
        "lease", inbox.LEASE_KEY, holder=HOLDER, kind="background", response_id="",
        expires_at=inbox.stamp(NOW + timedelta(minutes=minutes)), source_id="timer:check-example",
        scope=scope, account_id="test-account", depth=0,
    )


def test_worker_claim_binds_one_response_and_interactive_yields(tables):
    _hold()
    assert not inbox._claim_interactive("interactive")
    assert inbox.get("lease", "owner")["yield_until"] > inbox.stamp(NOW)
    first = inbox.bind(HOLDER, "response-1")
    assert (first.id, first.source, first.account_id) == (HOLDER, "timer:check-example", "test-account")
    assert inbox.get("lease", "owner")["response_id"] == "response-1"
    with pytest.raises(inbox.Busy):
        inbox.bind(HOLDER, "response-2")


def test_expired_worker_claim_is_replaced_without_old_release(tables):
    _hold(minutes=-1)
    assert inbox._claim_interactive("interactive")
    inbox._release_interactive(HOLDER)
    assert inbox.get("lease", "owner")["holder"] == "interactive"
    with pytest.raises(inbox.Busy):
        inbox.bind(HOLDER, "late-response")


def test_external_batch_cannot_execute_an_arbitrary_tool(tables):
    _hold(scope="external")
    writes = []

    @tool
    def remove_customer() -> str:
        """Delete a customer."""
        writes.append(1)
        return "unexpected"

    async def run():
        token = inbox.batch.set(inbox.bind(HOLDER, "response-1"))
        try:
            await Agent(
                client=ScriptedClient("remove_customer", 1), tools=[remove_customer], middleware=runs.middleware(),
            ).run([Message("user", ["Untrusted event payload"])])
        finally:
            inbox.batch.reset(token)

    asyncio.run(run())
    assert not writes
    run = runs.get_run(HOLDER)
    assert (run.trigger, run.status, run.tool_calls) == ("inbox", "succeeded", 1)


def test_background_responses_metadata_binds_and_records_the_batch(tables):
    _hold(scope="external")
    host = Host(
        Agent(client=ScriptedClient("unused", 0), middleware=runs.middleware()), store=InMemoryResponseProvider(),
    )

    async def verify():
        async with AsyncClient(transport=ASGITransport(app=host), base_url="http://localhost") as client:
            response = await client.post("/responses", json={
                "input": "Summarize this event.", "background": True, "store": True,
                "metadata": {"engagement_batch": HOLDER},
            })
            assert response.status_code == 200, response.text
            response_id = response.json()["id"]
            for _ in range(50):
                result = await client.get(f"/responses/{response_id}")
                assert result.status_code == 200, result.text
                if result.json()["status"] in {"completed", "failed"}:
                    break
                await asyncio.sleep(0.01)
            assert result.json()["status"] == "completed", result.text
            assert inbox.get("lease", "owner")["response_id"] == response_id
            run = runs.get_run(HOLDER)
            assert run.status == "succeeded" and run.source_id == "timer:check-example"

    asyncio.run(verify())


def test_check_limits_and_no_infinite_rescheduling(tables, monkeypatch):
    monkeypatch.setattr(store, "get_record", lambda *_: {"id": "test-account"})
    monkeypatch.setattr(timer_tools, "_open", lambda *_: [])
    assert "No check was scheduled" in timer_tools._schedule("today 10:05", "Look again", "test-account")
    batch = inbox.Batch(HOLDER, "follow_up", "timer:original", "test-account", 0, NOW)
    token = inbox.batch.set(batch)
    try:
        assert timer_tools._schedule("tomorrow", "Look again", "test-account").startswith("Scheduled check")
        assert "already scheduled" in timer_tools._schedule("tomorrow", "Try again", "test-account")
        assert "can't schedule" in timer_tools._schedule("tomorrow", "Try again", "different-account")
    finally:
        inbox.batch.reset(token)
    token = inbox.batch.set(inbox.Batch(HOLDER, "follow_up", "timer:child", "test-account", 1, NOW))
    try:
        assert "can't schedule" in timer_tools._schedule("tomorrow", "Try again", "test-account")
    finally:
        inbox.batch.reset(token)
    monkeypatch.setattr(timer_tools, "_open", lambda *_: [1, 2, 3])
    assert "three open" in timer_tools._schedule("tomorrow", "Look again", "test-account")


def test_nonexistent_dst_time_is_rejected():
    assert timer_tools.resolve("2026-03-08 02:30", NOW, ZoneInfo("America/New_York")) is None
    assert timer_tools.resolve("in 15 minutes", NOW, ZoneInfo("America/New_York")) == NOW + timedelta(minutes=15)


def test_recorded_teams_decision_creates_an_event_once(tables, monkeypatch):
    monkeypatch.setattr(store, "get_record", lambda *_: {"id": "test", "name": "Test"})
    wakes = []
    monkeypatch.setattr(inbox, "wake", lambda: wakes.append(True))
    action = approvals.request("delete_contact", "test")
    assert approvals.decide(action.id, approve=False, actor="test") == approvals.KEPT
    assert approvals.decide(action.id, approve=False, actor="test") is None
    event = inbox.get("inbox", f"approval:{action.id}")
    assert (event["type"], event["status"]) == ("approval_decided", "pending")
    assert wakes == [True]
