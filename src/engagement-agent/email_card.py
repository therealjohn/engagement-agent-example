# Copyright (c) Microsoft. All rights reserved.

"""Render the review-only email draft Adaptive Card from cards/email-draft.json.

Values are placed into the parsed template, never into its raw text, so quotes,
braces and placeholders in a draft stay literal and JSON serialization does the
escaping. Edit and Done replace the card; Done persists the body. There is no
send action: the agent has no mail-send permission.
"""

import copy
import json
import re
from pathlib import Path

TEMPLATE_PATH = Path(__file__).resolve().parent / "cards" / "email-draft.json"
EDIT_TEMPLATE_PATH = TEMPLATE_PATH.with_name("email-draft-edit.json")
EDIT_VERB = "editEmailDraft"
DONE_VERB = "doneEmailDraft"
# Older cards already in chat retain their original actions.
SAVE_VERB = "saveEmailDraft"
DISCARD_VERB = "discardEmailDraft"
DRAFT_ID = re.compile(r"draft-[0-9a-f]{12}")
BODY_LIMIT = 16000

PLACEHOLDER = re.compile(r"\{\{(\w+)\}\}")


class EmailCardError(ValueError):
    """The card can't be rendered from the given draft."""


def load_template(path: Path = TEMPLATE_PATH) -> dict:
    try:
        return json.loads(path.read_text(encoding="utf-8"))
    except FileNotFoundError as error:
        raise EmailCardError(f"The email draft card template is missing: {path}") from error


def render(
    *, draft_id: str, to: list[str], subject: str, body: str,
    editing: bool = False, template_path: Path | None = None,
) -> dict:
    """Return the draft card. Raise EmailCardError for a missing or invalid detail."""
    if not DRAFT_ID.fullmatch(draft_id or ""):
        raise EmailCardError("The email draft card needs a valid draft id.")
    values = {
        "draft_id": draft_id,
        "recipients": ", ".join(" ".join(name.split()) for name in to if name and name.strip()),
        "subject": " ".join((subject or "").split()),
        "body": (body or "").strip(),
    }
    missing = [name for name in ("recipients", "subject", "body") if not values[name]]
    if missing:
        raise EmailCardError(f"The email draft card needs: {', '.join(missing)}.")
    if len(values["body"]) > BODY_LIMIT:
        raise EmailCardError(f"The draft body is longer than {BODY_LIMIT} characters.")
    path = template_path or (EDIT_TEMPLATE_PATH if editing else TEMPLATE_PATH)
    return _fill(copy.deepcopy(load_template(path)), values)


def _fill(node, values: dict):
    if isinstance(node, dict):
        return {key: _fill(value, values) for key, value in node.items()}
    if isinstance(node, list):
        return [_fill(item, values) for item in node]
    if isinstance(node, str):
        return PLACEHOLDER.sub(lambda match: _value(match.group(1), values), node)
    return node


def _value(name: str, values: dict) -> str:
    if name not in values:
        raise EmailCardError(f"The email draft card template has an unknown field: {name}.")
    return values[name]
