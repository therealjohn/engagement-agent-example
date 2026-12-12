import json
import re
import shutil
from datetime import date
from pathlib import Path

import pytest

from engagement import review, store
from engagement.state import FollowUp

SAMPLE_DATA = Path(__file__).resolve().parents[3] / "samples" / "data"
AS_OF = date(2026, 12, 10)


@pytest.fixture
def data_root(tmp_path, monkeypatch):
    root = tmp_path / "engagement-data"
    shutil.copytree(SAMPLE_DATA, root / "inputs")
    monkeypatch.setenv("ENGAGEMENT_DATA_ROOT", str(root))
    return root


def worklist():
    return {item.account_id: item for item in review.build_worklist(store.load(), AS_OF)}


def triggers(item):
    return {trigger.evidence_id for trigger in item.triggers}


def valid_outcomes():
    outcomes = []
    for item in worklist().values():
        if item.needs_review:
            outcomes.append(
                review.Outcome(
                    account_id=item.account_id,
                    disposition="action",
                    rationale="Follow up on the triggering evidence.",
                    evidence_ids=[item.triggers[0].evidence_id],
                    next_step="Schedule a check-in.",
                    owner=item.owner,
                    due="2026-12-12",
                )
            )
    return outcomes


def test_sample_data_triggers(data_root):
    items = worklist()
    assert triggers(items["acct-contoso"]) == {"sig-contoso-tickets"}
    assert triggers(items["acct-fabrikam"]) == {"cmt-fabrikam-security"}
    assert triggers(items["acct-adventure-works"]) == {"sig-adventure-works-usage", "acct-adventure-works"}
    assert triggers(items["acct-tailwind"]) == {"sig-tailwind-errors"}, "a signal exactly at threshold triggers"
    assert not items["acct-northwind"].needs_review, "below threshold, nothing overdue, future meeting"


def test_completed_commitment_is_not_overdue(data_root):
    assert "cmt-tailwind-training" not in triggers(worklist()["acct-tailwind"])


def test_valid_outcomes_cover_every_account(data_root):
    outcomes = valid_outcomes()
    items = list(worklist().values())
    assert review.check_outcomes(items, outcomes, AS_OF) == []
    markdown = review.render_plan(items, outcomes, AS_OF)
    for item in items:
        assert markdown.count(f"## {item.name}\n") == 1
        assert item.account_id not in markdown
        assert all(evidence_id not in markdown for evidence_id in item.evidence)
    assert "**No action needed.** " + review.WAIT_REASON in markdown
    assert "**Next step:** Schedule a check-in." in markdown
    assert "- Due: Dec 12, 2026" in markdown
    assert "# Engagement review for Dec 10, 2026" in markdown
    assert "wait_by_rule" not in markdown
    assert not re.search(r"\b\d{4}-\d{2}-\d{2}\b", markdown)


@pytest.mark.parametrize("disposition", ["action", "wait"])
def test_plan_renders_evidence_descriptions_without_changing_ids(disposition):
    item = review.AccountReview(
        "acct-example", "Example Customer", "Sam", "Start a pilot.",
        triggers=[review.Trigger("cmt-example", "An overdue commitment.")],
        evidence={
            "cmt-example": "Send the summary, due 2026-12-09.",
            "sig-example": "Support requests rose on 2026-12-10.",
        },
    )
    outcome = review.Outcome(
        item.account_id, disposition, "Discuss the results from 2026-12-10.",
        ["cmt-example", "sig-example"], "Schedule a call.", "Sam", "2026-12-12",
    )
    assert review.check_outcomes([item], [outcome], AS_OF) == []

    markdown = review.render_plan([item], [outcome], AS_OF)

    assert "Send the summary, due Dec 9, 2026." in markdown
    assert "Support requests rose on Dec 10, 2026." in markdown
    assert "Discuss the results from Dec 10, 2026." in markdown
    assert ("**Next step:**" if disposition == "action" else "**Wait for now.**") in markdown
    assert all(raw not in markdown for raw in [item.account_id, *item.evidence])
    assert not re.search(r"\b\d{4}-\d{2}-\d{2}\b", markdown)
    assert outcome.evidence_ids == ["cmt-example", "sig-example"]
    assert review.check_outcomes([item], [outcome], AS_OF) == []


def test_plan_with_invalid_date_like_text_still_renders():
    item = review.AccountReview(
        "acct-example", "Example Customer", "Sam", "Start a pilot.",
        triggers=[review.Trigger("cmt-example", "An overdue commitment.")],
        evidence={"cmt-example": "Ticket 2026-13-45 is open."},
    )
    outcome = review.Outcome(item.account_id, "wait", "Waiting on the customer.", ["cmt-example"])

    markdown = review.render_plan([item], [outcome], AS_OF)

    assert "Ticket 2026-13-45 is open." in markdown


@pytest.mark.parametrize(
    "change, expected",
    [
        ({"evidence_ids": ["sig-contoso-tickets"]}, "does not belong"),
        ({"evidence_ids": []}, "at least one evidence"),
        ({"owner": ""}, "needs next_step and owner"),
        ({"due": "2026-12-01"}, "in the past"),
        ({"due": "next week"}, "YYYY-MM-DD"),
        ({"disposition": "maybe"}, "must be 'action' or 'wait'"),
        ({"account_id": "acct-northwind"}, "not an account that needs review"),
    ],
)
def test_invalid_outcomes_are_rejected(data_root, change, expected):
    outcomes = valid_outcomes()
    fabrikam = next(item for item in outcomes if item.account_id == "acct-fabrikam")
    for key, value in change.items():
        setattr(fabrikam, key, value)
    problems = review.check_outcomes(list(worklist().values()), outcomes, AS_OF)
    assert any(expected in problem for problem in problems), problems


def test_missing_and_duplicate_outcomes_are_rejected(data_root):
    outcomes = valid_outcomes()
    outcomes.append(outcomes[0])
    outcomes = [item for item in outcomes if item.account_id != "acct-tailwind"]
    problems = review.check_outcomes(list(worklist().values()), outcomes, AS_OF)
    assert any("more than one outcome" in problem for problem in problems)
    assert any("acct-tailwind: missing" in problem for problem in problems)


@pytest.mark.parametrize(
    "file, edit, expected",
    [
        ("accounts", lambda rows: rows.append(dict(rows[0])), "Duplicate id"),
        ("signals", lambda rows: rows[0].update(account_id="acct-missing"), "unknown account"),
        ("commitments", lambda rows: rows[0].update(due="12/05/2026"), "YYYY-MM-DD"),
        ("accounts", lambda rows: rows[0].pop("name"), "accounts.json item 0"),
    ],
)
def test_bad_input_fails_clearly(data_root, file, edit, expected):
    path = data_root / "inputs" / f"{file}.json"
    rows = json.loads(path.read_text())
    edit(rows)
    path.write_text(json.dumps(rows))
    with pytest.raises(store.DataError, match=expected):
        store.load()


def test_added_records_are_saved(data_root):
    data = store.load()
    account_id = store.new_id("acct", "Wide World Importers", store.all_ids(data))
    data.accounts.append(store.Account(account_id, "Wide World Importers", "Sam Rivera", "Start a pilot.", "2026-12-01"))
    store.save(data)
    assert account_id == "acct-wide-world-importers"
    assert worklist()[account_id].needs_review, "a new account with no next engagement needs review"


def test_data_root_is_required(monkeypatch):
    monkeypatch.delenv("ENGAGEMENT_DATA_ROOT", raising=False)
    with pytest.raises(store.DataError, match="not set"):
        store.data_root()


def test_data_root_inside_repository_is_rejected(monkeypatch):
    monkeypatch.setenv("ENGAGEMENT_DATA_ROOT", str(Path(store.__file__).parent))
    with pytest.raises(store.DataError, match="inside the repository"):
        store.data_root()


def test_plan_is_written_to_output(data_root):
    path = review.write_plan("# Plan\n", AS_OF)
    assert path == data_root.resolve() / "output" / "plan-2026-12-10.md"

@pytest.mark.parametrize(
    "due, should_trigger",
    [("2026-12-09", True), ("2026-12-10", False)],
)
def test_open_follow_up_triggers_only_when_past_due(data_root, due, should_trigger):
    follow_up = FollowUp(
        id="fup-test",
        account_id="acct-contoso",
        description="Send a usage summary",
        owner="Sam",
        due=due,
        status="open",
        created_at="2026-12-01T00:00:00+00:00",
        completed_at=None,
    )
    item = next(
        row
        for row in review.build_worklist(store.load(), AS_OF, [follow_up])
        if row.account_id == "acct-contoso"
    )

    assert ("fup-test" in triggers(item)) is should_trigger

def test_archived_accounts_are_not_reviewed(data_root):
    path = data_root / "inputs" / "accounts.json"
    rows = json.loads(path.read_text(encoding="utf-8"))
    for row in rows:
        if row["id"] == "acct-fabrikam":
            row["status"] = "archived"
    path.write_text(json.dumps(rows), encoding="utf-8")

    assert "acct-fabrikam" not in worklist()


def test_undated_follow_up_is_evidence_but_not_overdue(data_root):
    follow_up = FollowUp("fup-1", "acct-northwind", "Call", "", None, "open", "2026-12-01", None)

    items = review.build_worklist(store.load(), AS_OF, [follow_up])

    northwind = next(item for item in items if item.account_id == "acct-northwind")
    assert "fup-1" in northwind.evidence and not northwind.needs_review


def test_agent_save_keeps_web_app_properties_in_local_files(data_root):
    data = store.load()
    data.accounts[0].goal = "Changed"
    store.save(data)

    rows = json.loads((data_root / "inputs" / "accounts.json").read_text(encoding="utf-8"))
    first = next(row for row in rows if row["id"] == data.accounts[0].id)
    assert first["goal"] == "Changed" and first["milestone"]
