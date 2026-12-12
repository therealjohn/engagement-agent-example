import asyncio
import json

import pytest

import status_card
import teams
from test_crm_tools import backend  # noqa: F401


def test_status_card_has_two_columns_colors_and_bold_follow_up():
    customers = [
        status_card.CustomerStatus(name='Contoso "{{name}}"', status="attention", summary="Tickets are above threshold.", next_action="Review support readiness."),
        status_card.CustomerStatus(name="Northwind", status="wait", summary="Usage is within normal variation.", next_action="Wait until Tuesday."),
        status_card.CustomerStatus(name="Fabrikam", status="at-risk", summary="Rollout is blocked.", next_action="Ask for a send date."),
    ]
    card = status_card.render("Daily review", "Two accounts need attention.", customers)
    assert card["msteams"] == {"width": "Full"} and "actions" not in card
    for row, customer, color, style in zip(card["body"][2:], customers, ["Warning", "Good", "Attention"], ["emphasis", "good", "attention"]):
        assert row["style"] == style
        left, right = row["items"][0]["columns"]
        dot, name = left["items"][0]["inlines"]
        assert dot["color"] == color and name["text"] == customer.name
        assert left["items"][1]["text"], "Status must not rely only on color."
        assert right["items"][0]["inlines"][0]["text"] == customer.summary
        action, = right["items"][1]["inlines"]
        assert action["text"] == customer.next_action and action["weight"] == "Bolder"


def test_status_tool_returns_web_card_and_sends_only_when_requested(monkeypatch):
    sent = []

    async def send(card, summary):
        sent.append((card, summary))

    monkeypatch.setattr(teams, "send_card", send)
    args = {"title": "Update", "summary": "One can wait.", "customers": [
        {"name": "Northwind", "status": "wait", "summary": "All on track.", "next_action": "Wait."},
    ]}
    reply = json.loads(asyncio.run(status_card.show_status_update.func(**args)))
    assert reply["adaptive_card"]["id"] == "status-update" and sent == []
    asyncio.run(status_card.show_status_update.func(**args, send_to_teams=True))
    assert sent == [(reply["adaptive_card"], "One can wait.")]


def test_teams_turn_automatically_presents_status_card(monkeypatch):
    sent = []

    async def send(card, summary):
        sent.append(card)

    monkeypatch.setattr(teams, "send_card", send)
    monkeypatch.setattr(teams, "load_history", lambda: [])
    monkeypatch.setattr(teams, "append_history", lambda *entries: None)

    class Agent:
        async def run(self, messages):
            await status_card.show_status_update.func("Update", "No customers need attention.", [])
            return type("Response", (), {"text": "Updated."})()

    asyncio.run(teams.answer(Agent(), "Give me a status update"))
    assert len(sent) == 1 and sent[0]["id"] == "status-update"
    assert teams._in_teams_turn.get() is False


@pytest.mark.parametrize("field", ["name", "summary", "next_action"])
def test_blank_customer_details_are_not_silently_rendered(field):
    customer = {"name": "Northwind", "status": "wait", "summary": "All on track.", "next_action": "Wait.", field: " "}
    reply = asyncio.run(status_card.show_status_update.func("Update", "One can wait.", [customer]))
    assert reply.startswith("Status card not shown:")


def test_daily_review_is_saved_before_its_card_is_returned(backend, monkeypatch):  # noqa: F811
    import main
    from test_review import AS_OF, valid_outcomes, worklist

    written = []
    monkeypatch.setattr(main.review, "write_plan", lambda markdown, as_of: written.append((markdown, as_of)))
    outcomes = [outcome.__dict__ for outcome in valid_outcomes()]
    reply = json.loads(asyncio.run(main.save_review_plan.func(outcomes, AS_OF.isoformat())))
    assert written and written[0][1] == AS_OF
    assert "**Next step:**" in written[0][0]
    card = reply["adaptive_card"]
    assert len(card["body"][2:]) == len(worklist())
    assert any(row["style"] == "good" for row in card["body"][2:])
    assert any(row["style"] == "emphasis" for row in card["body"][2:])
    written.clear()
    invalid = asyncio.run(main.save_review_plan.func([], AS_OF.isoformat()))
    assert invalid.startswith("The plan was not saved.") and not written
