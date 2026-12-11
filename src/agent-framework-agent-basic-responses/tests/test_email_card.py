import fnmatch
import json
from pathlib import Path

import pytest

import email_card

DRAFT = {
    "draft_id": "draft-0123456789ab",
    "to": ["Ana Ruiz <ana@contoso.com>"],
    "subject": "Renewal recap",
    "body": "Thanks for today.",
}


def _visible(card) -> str:
    """Text a person can see: everything except action data."""
    shown = {k: v for k, v in card.items() if k != "actions"}
    titles = [action["title"] for action in card["actions"]]
    return json.dumps(shown) + json.dumps(titles)


def test_card_shows_full_width_read_only_body():
    card = email_card.render(**DRAFT)
    assert card["type"] == "AdaptiveCard" and card["version"] == "1.5"
    facts = {fact["title"]: fact["value"] for fact in card["body"][1]["facts"]}
    assert facts == {"To": "Ana Ruiz <ana@contoso.com>", "Subject": "Renewal recap"}
    body = card["body"][2]
    assert body["type"] == "RichTextBlock" and body["inlines"][0]["text"] == "Thanks for today."
    assert card["msteams"] == {"width": "Full"}
    assert DRAFT["draft_id"] not in _visible(card)


def test_card_has_only_edit_or_done_and_cannot_send():
    for editing, verb, title, inputs in [
        (False, email_card.EDIT_VERB, "Edit", "none"),
        (True, email_card.DONE_VERB, "Done", "auto"),
    ]:
        card = email_card.render(**DRAFT, editing=editing)
        action, = card["actions"]
        assert (action["type"], action["verb"], action["title"]) == ("Action.Execute", verb, title)
        assert action["data"] == {"draftId": DRAFT["draft_id"]} and action["associatedInputs"] == inputs
        assert action["fallback"]["type"] == "Action.Submit"
        assert action["fallback"]["data"] == {"action": verb, "draftId": DRAFT["draft_id"]}
        assert "send" not in json.dumps(card["actions"]).lower()
    container = email_card.render(**DRAFT, editing=True)["body"][2]
    assert container["minHeight"] == "300px"
    body = container["items"][0]
    assert body["type"] == "Input.Text" and body["isMultiline"] and body["height"] == "stretch"
    assert body["value"] == DRAFT["body"]


def test_draft_text_is_escaped_by_json_not_substituted():
    body = 'Quote "this" {{draft_id}} \\ }{ </script>\nSecond line'
    card = email_card.render(**{**DRAFT, "body": body})
    assert card["body"][2]["inlines"][0]["text"] == body
    assert json.loads(json.dumps(card))["body"][2]["inlines"][0]["text"] == body


@pytest.mark.parametrize(
    "change",
    [{"draft_id": "drafts"}, {"to": []}, {"to": [" "]}, {"subject": " "}, {"body": ""}, {"body": "x" * 16001}],
)
def test_incomplete_drafts_are_rejected(change):
    with pytest.raises(email_card.EmailCardError):
        email_card.render(**{**DRAFT, **change})


def test_missing_template_is_a_clear_error(tmp_path):
    with pytest.raises(email_card.EmailCardError, match="template is missing"):
        email_card.render(**DRAFT, template_path=tmp_path / "nope.json")


def test_template_is_in_the_container_build_context():
    root = Path(email_card.__file__).resolve().parent
    relative = email_card.TEMPLATE_PATH.relative_to(root).as_posix()
    assert email_card.TEMPLATE_PATH.is_file()
    assert "COPY . ." in (root / "Dockerfile").read_text()
    ignored = [line.strip() for line in (root / ".dockerignore").read_text().splitlines() if line.strip() and not line.startswith("#")]
    assert not any(fnmatch.fnmatch(relative, pattern) or relative.startswith(pattern.rstrip("/") + "/") for pattern in ignored)
