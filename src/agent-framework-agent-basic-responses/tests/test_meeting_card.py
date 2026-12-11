import json
from datetime import datetime, timedelta, timezone

import pytest

import meeting_card

START = datetime(2026, 12, 12, 19, 0, tzinfo=timezone.utc)
EMAIL = "mei@contoso.example.com"


def _details(**overrides):
    details = {
        "customer": "Contoso",
        "attendee_name": "Mei Chen",
        "attendee_email": EMAIL,
        "subject": "Renewal review",
        "local_time": "Saturday, December 12 at 2:00 PM (America/New_York)",
        "request_id": "meeting-abc123",
        "url": meeting_card.schedule_url(EMAIL, "Renewal review", START, START + timedelta(minutes=30)),
    }
    return details | overrides


def _visible_text(card: dict) -> str:
    texts = [block["text"] for block in card["body"] if block.get("type") == "TextBlock"]
    for block in card["body"]:
        texts += [f"{fact['title']} {fact['value']}" for fact in block.get("facts", [])]
    texts += [action["title"] for action in card["actions"]]
    return "\n".join(texts)


def test_card_shows_the_meeting_without_ids_or_urls():
    card = meeting_card.render(**_details())

    text = _visible_text(card)
    for value in ("Contoso", "Mei Chen", "Renewal review", "Saturday, December 12 at 2:00 PM"):
        assert value in text
    assert "meeting-abc123" not in text and "http" not in text and "{{" not in text


def test_card_has_one_teams_link_and_one_dismiss_action_with_a_submit_fallback():
    card = meeting_card.render(**_details())

    assert card["type"] == "AdaptiveCard" and card["version"] == "1.5"
    open_url, execute = card["actions"]
    assert open_url["type"] == "Action.OpenUrl"
    assert open_url["url"].startswith("https://teams.microsoft.com/l/meeting/new?")
    assert "attendees=mei%40contoso.example.com" in open_url["url"]
    assert "startTime=2026-12-12T19%3A00%3A00%2B00%3A00" in open_url["url"]
    assert execute["type"] == "Action.Execute" and execute["verb"] == "dismissMeetingRequest"
    assert execute["data"] == {"requestId": "meeting-abc123"}
    assert execute["fallback"]["type"] == "Action.Submit"
    assert execute["fallback"]["data"] == {"action": "dismissMeetingRequest", "requestId": "meeting-abc123"}
    types = json.dumps(card)
    assert "Action.Http" not in types and "calendar" not in open_url["url"].lower()


def test_text_is_escaped_by_json_serialization():
    subject = 'Q1 "plan" {{request_id}} ${x} \\ }{ </script>'
    card = meeting_card.render(**_details(subject=subject, customer='Contoso "West"'))

    assert json.loads(json.dumps(card)) == card
    facts = {fact["title"]: fact["value"] for fact in card["body"][1]["facts"]}
    assert facts["Subject"] == subject, "placeholders inside values stay literal"
    assert facts["Customer"] == 'Contoso "West"'


def test_links_are_removed_from_visible_text():
    card = meeting_card.render(**_details(subject="Renewal review https://contoso.example.com/thread/42"))

    assert "http" not in _visible_text(card)


@pytest.mark.parametrize(
    "field", ["customer", "subject", "local_time", "request_id", "url", "attendee_email"]
)
def test_each_required_field_is_checked(field):
    with pytest.raises(meeting_card.MeetingCardError):
        meeting_card.render(**_details(**{field: "  " if field != "url" else ""}))


@pytest.mark.parametrize("email", ["the account lead", "mei@", "mei chen@contoso.example.com", None])
def test_unresolved_attendee_gets_no_scheduling_link(email):
    with pytest.raises(meeting_card.MeetingCardError, match="resolved"):
        meeting_card.render(**_details(attendee_email=email))
    with pytest.raises(meeting_card.MeetingCardError):
        meeting_card.schedule_url(email, "Renewal review", START)


def test_link_must_be_a_teams_link_for_the_same_attendee():
    other = meeting_card.schedule_url("someone@fabrikam.example.com", "Renewal review", START)
    with pytest.raises(meeting_card.MeetingCardError, match="resolved attendee"):
        meeting_card.render(**_details(url=other))
    with pytest.raises(meeting_card.MeetingCardError, match="Teams"):
        meeting_card.render(**_details(url="https://outlook.office.com/calendar/deeplink/compose?to=" + EMAIL))


def test_template_loads_relative_to_the_package(tmp_path, monkeypatch):
    monkeypatch.chdir(tmp_path)

    assert meeting_card.TEMPLATE_PATH.is_absolute()
    assert meeting_card.render(**_details())["type"] == "AdaptiveCard"


def test_missing_template_is_a_clear_error(tmp_path):
    with pytest.raises(meeting_card.MeetingCardError, match="template is missing"):
        meeting_card.render(**_details(), template_path=tmp_path / "meeting-proposal.json")


def test_template_is_in_the_container_build_context():
    from fnmatch import fnmatch

    root = meeting_card.TEMPLATE_PATH.parents[1]
    relative = meeting_card.TEMPLATE_PATH.relative_to(root).as_posix()
    parts = relative.split("/")
    candidates = ["/".join(parts[: i + 1]) for i in range(len(parts))] + parts
    for name in (".dockerignore", ".azdignore"):
        ignore = root / name
        if not ignore.exists():
            continue
        patterns = [line.strip() for line in ignore.read_text().splitlines() if line.strip() and not line.startswith("#")]
        excluded = [p for p in patterns if not p.startswith("!") and any(fnmatch(c, p.strip("/")) for c in candidates)]
        assert not excluded, f"{name} excludes the card template: {excluded}"
