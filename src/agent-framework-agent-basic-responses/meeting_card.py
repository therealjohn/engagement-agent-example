# Copyright (c) Microsoft. All rights reserved.

"""Render the meeting proposal Adaptive Card from cards/meeting-proposal.json.

Values are placed into the parsed template, never into its raw text, so quotes,
braces and placeholders inside user-supplied text stay literal and JSON
serialization does the escaping. The card only proposes a time: its link opens
a Teams scheduling draft, and nothing here writes to a calendar.
"""

import copy
import json
import re
from datetime import datetime, timezone
from pathlib import Path
from urllib.parse import parse_qs, urlencode, urlsplit

TEMPLATE_PATH = Path(__file__).resolve().parent / "cards" / "meeting-proposal.json"
DISMISS_VERB = "dismissMeetingRequest"
SCHEDULE_URL = "https://teams.microsoft.com/l/meeting/new"

PLACEHOLDER = re.compile(r"\{\{(\w+)\}\}")
EMAIL = re.compile(r"[^@\s,;<>()\"']+@[^@\s,;<>()\"']+\.[A-Za-z]{2,}")
URL = re.compile(r"https?://\S+", re.IGNORECASE)
FIELDS = ("customer", "attendee", "subject", "local_time", "request_id", "schedule_url")


class MeetingCardError(ValueError):
    """The card can't be rendered from the given details."""


def schedule_url(attendee_email: str, subject: str, start: datetime, end: datetime | None = None) -> str:
    """Build a Teams deep link that opens a new meeting draft. It sends nothing."""
    _check_email(attendee_email)
    if start.tzinfo is None:
        raise MeetingCardError("The start time needs a time zone.")
    query = {
        "subject": subject,
        "attendees": attendee_email,
        "startTime": start.astimezone(timezone.utc).isoformat(),
    }
    if end is not None:
        query["endTime"] = end.astimezone(timezone.utc).isoformat()
    return f"{SCHEDULE_URL}?{urlencode(query)}"


def load_template(path: Path = TEMPLATE_PATH) -> dict:
    try:
        return json.loads(path.read_text(encoding="utf-8"))
    except FileNotFoundError as error:
        raise MeetingCardError(f"The meeting card template is missing: {path}") from error


def render(
    *,
    customer: str,
    attendee_name: str | None,
    attendee_email: str,
    subject: str,
    local_time: str,
    request_id: str,
    url: str,
    template_path: Path = TEMPLATE_PATH,
) -> dict:
    """Return the proposal card. Raise MeetingCardError for missing or unresolved details."""
    _check_email(attendee_email)
    _check_url(url, attendee_email)
    values = {
        "customer": _visible(customer),
        "attendee": _visible(attendee_name or attendee_email),
        "subject": _visible(subject),
        "local_time": _visible(local_time),
        "request_id": (request_id or "").strip(),
        "schedule_url": url,
    }
    missing = [name for name in FIELDS if not values[name]]
    if missing:
        raise MeetingCardError(f"The meeting card needs: {', '.join(missing)}.")
    return _fill(copy.deepcopy(load_template(template_path)), values)


def _check_email(email: str | None) -> None:
    if not email or not EMAIL.fullmatch(email.strip()):
        raise MeetingCardError("The attendee isn't resolved to a valid email address.")


def _check_url(url: str | None, attendee_email: str) -> None:
    if not url:
        raise MeetingCardError("The meeting card needs: schedule_url.")
    parts = urlsplit(url)
    if f"{parts.scheme}://{parts.netloc}{parts.path}" != SCHEDULE_URL:
        raise MeetingCardError("The scheduling link isn't a Teams meeting link.")
    attendees = parse_qs(parts.query).get("attendees", [""])[0]
    if attendees.strip().lower() != attendee_email.strip().lower():
        raise MeetingCardError("The scheduling link doesn't invite the resolved attendee.")


def _visible(text: str | None) -> str:
    """Card text, without links or extra whitespace."""
    return " ".join(URL.sub("", text or "").split())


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
        raise MeetingCardError(f"The meeting card template has an unknown field: {name}.")
    return values[name]
