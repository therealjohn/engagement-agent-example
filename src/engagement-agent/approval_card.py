"""Adaptive Card for an agent-requested CRM deletion."""

import json
from pathlib import Path

from engagement.approvals import PendingAction

APPROVE_VERB = "approveAction"
REJECT_VERB = "rejectAction"
TEMPLATE = Path(__file__).resolve().parent / "cards" / "approval.json"


def render(action: PendingAction) -> dict:
    card = json.loads(TEMPLATE.read_text(encoding="utf-8"))
    card["body"][1]["inlines"][0]["text"] = action.summary
    for button in card["actions"]:
        button["data"]["actionId"] = action.id
        button["fallback"]["data"]["actionId"] = action.id
    return card


def resolved(message: str) -> dict:
    return {
        "type": "AdaptiveCard", "version": "1.5",
        "body": [{"type": "TextBlock", "text": message, "wrap": True}],
    }
