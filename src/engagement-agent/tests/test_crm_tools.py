import asyncio
import json
import shutil
from datetime import date

import pytest

import crm_tools as crm
from engagement import approvals, azure_storage, state, store
from test_azure_storage import SAMPLE_DATA, FakeBlobService, FakeTableService


@pytest.fixture(params=["local", "azure"])
def backend(request, tmp_path, monkeypatch):
    """Run each test against the local JSON files and against fake Azure tables."""
    if request.param == "local":
        root = tmp_path / "engagement-data"
        shutil.copytree(SAMPLE_DATA, root / "inputs")
        monkeypatch.delenv("ENGAGEMENT_STORAGE", raising=False)
        monkeypatch.setenv("ENGAGEMENT_DATA_ROOT", str(root))
    else:
        tables = FakeTableService()
        monkeypatch.setenv("ENGAGEMENT_STORAGE", "azure")
        monkeypatch.setenv("ENGAGEMENT_SEED_DIR", str(SAMPLE_DATA))
        monkeypatch.delenv("ENGAGEMENT_DATA_ROOT", raising=False)
        monkeypatch.setattr(azure_storage, "table_service", lambda: tables)
        monkeypatch.setattr(azure_storage, "blob_service", FakeBlobService)
    azure_storage.ensure_seeded.cache_clear()
    yield request.param
    azure_storage.ensure_seeded.cache_clear()


def _note_ids(account_id):
    return {row["id"] for row in store.list_related("notes", account_id)}


def test_notes_can_be_added_edited_and_deleted(backend):
    before = _note_ids("acct-adventure-works")
    reply = crm.add_note.func("acct-adventure-works", "Had a call and worked out their issues.", occurred_on="2026-12-09")
    (note_id,) = _note_ids("acct-adventure-works") - before
    assert reply == "Saved note for Adventure Works."
    assert all(raw not in reply for raw in (note_id, "acct-adventure-works", "2026-12-09"))

    crm.update_note.func(note_id, kind="update")
    saved = store.get_record("notes", note_id)
    assert (saved["kind"], saved["body"], saved["occurred_on"]) == (
        "update", "Had a call and worked out their issues.", "2026-12-09"
    )

    request = json.loads(asyncio.run(crm.delete_note.func(note_id)))
    assert request["message"] == approvals.WAITING
    assert _note_ids("acct-adventure-works") == before | {note_id}
    action_id = request["adaptive_card"]["actions"][0]["data"]["actionId"]
    assert approvals.decide(action_id, approve=True, actor="test") == "Deleted the note."
    assert _note_ids("acct-adventure-works") == before


def test_unknown_account_or_bad_date_saves_nothing(backend):
    before = store.list_records("notes")
    assert "Unknown account" in crm.add_note.func("acct-missing", "Hello")
    assert "empty" in crm.add_note.func("acct-contoso", " \n ")
    assert "YYYY-MM-DD" in crm.add_note.func("acct-contoso", "Hello", occurred_on="next week")
    assert store.list_records("notes") == before
    assert "Unknown label" in crm.update_account.func("acct-contoso", industry_label_id="lbl-missing")


def test_update_confirmation_names_customer_and_preserves_timeline_entry(backend):
    before = _note_ids("acct-contoso")

    reply = crm.add_note.func("acct-contoso", "  Pilot is ready.  ", kind="update")

    (note_id,) = _note_ids("acct-contoso") - before
    saved = store.get_record("notes", note_id)
    assert reply == "Saved update for Contoso."
    assert all(raw not in reply for raw in (note_id, "acct-contoso", saved["occurred_on"]))
    assert (saved["account_id"], saved["kind"], saved["body"], saved["occurred_on"]) == (
        "acct-contoso", "update", "Pilot is ready.", date.today().isoformat()
    )


def test_note_write_failure_is_not_reported_as_success(backend, monkeypatch):
    before = store.list_records("notes")

    def fail_write(name, row):
        raise OSError("Timeline write failed")

    monkeypatch.setattr(store, "add_related", fail_write)

    with pytest.raises(OSError, match="Timeline write failed"):
        crm.add_note.func("acct-contoso", "Hello")
    assert store.list_records("notes") == before


def test_blocker_owners_link_contacts_and_resolving_stamps_the_time(backend):
    crm.add_blocker.func("acct-contoso", "Security review pending", owners=["Mei Tanaka", "me", "Pat"])
    blocker = next(b for b in store.list_related("blockers", "acct-contoso") if b["title"] == "Security review pending")
    assert blocker["owners"] == [
        {"kind": "contact", "contactId": "ct-contoso-mei"},
        {"kind": "me"},
        {"kind": "person", "name": "Pat"},
    ]
    assert blocker["owner"] == "Mei Tanaka, Me, Pat"

    crm.update_blocker.func(blocker["id"], status="resolved")
    assert store.get_record("blockers", blocker["id"])["resolved_at"]


def test_deleting_a_label_clears_it_from_customers(backend):
    request = json.loads(asyncio.run(crm.delete_label.func("lbl-retail")))
    action_id = request["adaptive_card"]["actions"][0]["data"]["actionId"]
    assert "removes the label from customers" in approvals.get(action_id).summary
    assert approvals.decide(action_id, approve=True, actor="test") == "Deleted the label."
    accounts = {row["id"]: row for row in store.list_records("accounts")}
    assert not accounts["acct-northwind"].get("industry_label_id")
    assert accounts["acct-contoso"]["industry_label_id"] == "lbl-software"


def test_account_delete_needs_confirmation_and_cascades(backend):
    follow_up = state.get_store().add("fup-test", "acct-fabrikam", "Send the deck", "Ana", "2026-12-20")
    crm.add_follow_up_step.func(follow_up.id, "Draft slides")

    request = json.loads(asyncio.run(crm.delete_account.func("acct-fabrikam")))
    action_id = request["adaptive_card"]["actions"][0]["data"]["actionId"]
    assert "related records" in approvals.get(action_id).summary
    assert store.get_record("accounts", "acct-fabrikam") is not None

    assert approvals.decide(action_id, approve=True, actor="test") == "Deleted the customer."
    assert store.get_record("accounts", "acct-fabrikam") is None
    assert store.list_related("contacts", "acct-fabrikam") == []
    assert store.list_related("notes", "acct-fabrikam") == []
    assert state.get_store().get("fup-test") is None
    assert [r for r in store.list_records("followupsteps") if r["followup_id"] == "fup-test"] == []
    store.load()  # the remaining data still validates


def test_follow_up_steps_and_due_date_can_change(backend):
    follow_up = state.get_store().add("fup-test", "acct-contoso", "Send the deck", "Mei", "2026-12-20")
    crm.add_follow_up_step.func(follow_up.id, "Draft slides")
    crm.add_follow_up_step.func(follow_up.id, "Review with Luis")
    steps = [r for r in store.list_records("followupsteps") if r["followup_id"] == follow_up.id]
    assert sorted(r["position"] for r in steps) == [0, 1]

    crm.update_follow_up_step.func(steps[0]["id"], done=True)
    assert store.get_record("followupsteps", steps[0]["id"])["done"] is True

    crm.update_follow_up.func(follow_up.id, due="2026-12-31")
    assert state.get_store().get(follow_up.id).due == "2026-12-31"
