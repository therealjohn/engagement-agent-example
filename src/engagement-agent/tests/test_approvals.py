import asyncio
import json
import threading
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timedelta, timezone
from pathlib import Path

import pytest

import crm_tools
from engagement import approvals, store
from test_crm_tools import backend  # noqa: F401

CONTACT_ID = "ct-fabrikam-ana"


def test_delete_tools_match_the_shared_executor_contract():
    contract = json.loads(Path(__file__).with_name("approval-executors.json").read_text(encoding="utf-8"))
    assert {name: target.argument for name, target in approvals.EXECUTORS.items()} == contract
    assert {tool.name for tool in crm_tools.TOOLS if tool.name.startswith("delete_")} == set(contract)


@pytest.mark.parametrize(
    ("tool", "record_id"),
    [
        ("delete_account", "acct-fabrikam"), ("delete_note", "note-fabrikam-1"),
        ("delete_contact", CONTACT_ID), ("delete_label", "lbl-retail"),
        ("delete_blocker", "blk-fabrikam-1"), ("delete_follow_up", "fup-test"),
        ("delete_follow_up_step", "step-test"),
    ],
)
def test_delete_tools_request_without_removing_records(backend, monkeypatch, tool, record_id):  # noqa: F811
    target = approvals.EXECUTORS[tool]
    monkeypatch.setattr(
        approvals.DeleteTarget, "read", lambda *_: {target.label: "Test record", "followup_id": "fup-test"},
    )

    def unexpected_delete(*_):
        pytest.fail("The model-facing tool attempted a deletion.")

    monkeypatch.setattr(approvals.DeleteTarget, "delete", unexpected_delete)
    tool_func = next(item.func for item in crm_tools.TOOLS if item.name == tool)
    response = json.loads(asyncio.run(tool_func(record_id)))

    card = response["adaptive_card"]
    action_id = card["actions"][0]["data"]["actionId"]
    action = approvals.get(action_id)
    assert response["message"] == approvals.WAITING
    assert action.status == "pending" and action.tool == tool
    assert json.loads(action.arguments) == {target.argument: record_id}
    assert "Test record" in action.summary


@pytest.mark.parametrize(("approve", "hours", "status", "message"), [
    (False, 0, "rejected", approvals.KEPT),
    (True, 1, "expired", approvals.EXPIRED),
])
def test_keep_and_expiry_leave_the_record_intact(backend, monkeypatch, approve, hours, status, message):  # noqa: F811
    start = datetime(2026, 12, 14, tzinfo=timezone.utc)
    monkeypatch.setenv("APPROVAL_TTL_HOURS", "1")
    monkeypatch.setattr(approvals, "_now", lambda: start)
    action = approvals.request("delete_contact", CONTACT_ID)
    monkeypatch.setattr(approvals, "_now", lambda: start + timedelta(hours=hours))

    assert approvals.decide(action.id, approve=approve, actor="test") == message
    assert approvals.get(action.id).status == status
    assert approvals.decide(action.id, approve=True, actor="test") is None
    assert store.get_record("contacts", CONTACT_ID)


def test_concurrent_clicks_only_execute_one_delete(backend, monkeypatch):  # noqa: F811
    action = approvals.request("delete_contact", CONTACT_ID)
    claim = approvals._claim
    barrier = threading.Barrier(2)
    executed = []
    delete = store.delete_record

    def overlap(*args, **kwargs):
        barrier.wait(timeout=5)
        return claim(*args, **kwargs)

    def track(table, record_id):
        executed.append((table, record_id))
        return delete(table, record_id)

    monkeypatch.setattr(approvals, "_claim", overlap)
    monkeypatch.setattr(store, "delete_record", track)
    with ThreadPoolExecutor(max_workers=2) as pool:
        replies = list(pool.map(lambda _: approvals.decide(action.id, approve=True, actor="test"), range(2)))

    assert replies.count(None) == 1
    assert replies.count("Deleted the contact.") == 1
    assert executed == [("contacts", CONTACT_ID)]
    assert approvals.get(action.id).result == "Deleted the contact."


def test_missing_request_or_target_does_not_run_a_delete(backend):  # noqa: F811
    assert approvals.request("delete_contact", "missing") is None
    assert approvals.decide("act-" + "0" * 24, approve=True, actor="test") == approvals.MISSING
    assert store.get_record("contacts", CONTACT_ID)


def test_executor_failure_is_recorded_and_not_retried(backend, monkeypatch):  # noqa: F811
    action = approvals.request("delete_contact", CONTACT_ID)

    def fail(*_):
        raise OSError("Storage failure")

    monkeypatch.setattr(store, "delete_record", fail)
    assert approvals.decide(action.id, approve=True, actor="test") == approvals.FAILED
    failed = approvals.get(action.id)
    assert (failed.status, failed.result, failed.decided_by) == ("failed", approvals.FAILED, "test")
    assert approvals.decide(action.id, approve=True, actor="test") is None
    assert store.get_record("contacts", CONTACT_ID)
