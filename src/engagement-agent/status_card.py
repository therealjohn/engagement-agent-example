"""Customer status rows shared by Teams and web."""

import copy
import json
from datetime import date
from pathlib import Path
from typing import Annotated, Literal

from agent_framework import tool
from pydantic import BaseModel, Field

TEMPLATE_PATH = Path(__file__).resolve().parent / "cards" / "status-update.json"
ALREADY_SENT_TODAY = (
    "Today's status card was already sent to Teams, so it wasn't sent again. "
    "To send something new today, use send_teams_message."
)
STATUS = {
    "attention": ("Warning", "emphasis", "Needs attention"),
    "at-risk": ("Attention", "attention", "At risk"),
    "wait": ("Good", "good", "Can wait"),
}


class CustomerStatus(BaseModel):
    name: str = Field(min_length=1, max_length=200)
    status: Literal["attention", "at-risk", "wait"]
    summary: str = Field(min_length=1, max_length=1000, description="One or two evidence-backed sentences.")
    next_action: str = Field(min_length=1, max_length=600, description="The top action or follow-up, or why to wait.")


def render(title: str, summary: str, customers: list[CustomerStatus]) -> dict:
    if not title.strip() or not summary.strip():
        raise ValueError("A status card needs a title and summary.")
    card = json.loads(TEMPLATE_PATH.read_text(encoding="utf-8"))
    heading, subtitle, row_template = card["body"]
    heading["text"], subtitle["text"] = title.strip(), summary.strip()
    card["body"] = [heading, subtitle]
    for customer in customers:
        if not all(value.strip() for value in (customer.name, customer.summary, customer.next_action)):
            raise ValueError("Each customer needs a name, summary, and top action or reason to wait.")
        row = copy.deepcopy(row_template)
        color, style, label = STATUS[customer.status]
        row["style"] = style
        left, right = row["items"][0]["columns"]
        dot, name = left["items"][0]["inlines"]
        dot["color"], name["text"] = color, customer.name.strip()
        left["items"][1]["text"] = label
        right["items"][0]["inlines"][0]["text"] = customer.summary.strip()
        right["items"][1]["inlines"][0]["text"] = customer.next_action.strip()
        card["body"].append(row)
    return card


@tool(approval_mode="never_require")
async def show_status_update(
    title: Annotated[str, Field(description="Short title with a readable date, when relevant.")],
    summary: Annotated[str, Field(description="Short overview of who needs attention and who can wait.")],
    customers: Annotated[list[CustomerStatus], Field(max_length=30, description="One row per customer, at most 30.")],
    send_to_teams: Annotated[bool, Field(description="True only when asked to send to Teams, including scheduled runs.")] = False,
) -> str:
    """Display a two-column customer status card in web or Teams. Use for status updates and
    review summaries. Supply evidence-backed summaries and one top action per customer."""
    import teams

    try:
        checked = [CustomerStatus.model_validate(customer) for customer in customers]
        if len(checked) > 30:
            raise ValueError("A status card supports at most 30 customers.")
        card = render(title, summary, checked)
    except ValueError as error:
        return f"Status card not shown: {error}"
    # One status card is sent to Teams outside a Teams turn per day, so a retried routine
    # doesn't send a second one. The key can't include the title: a retry writes a new one.
    return await teams.present_card(
        card,
        summary,
        send_to_teams=send_to_teams,
        once_key=f"status-card:{date.today().isoformat()}",
        already_sent=ALREADY_SENT_TODAY,
    )
