"""Choose which accounts need attention, check proposed outcomes, and write the plan."""

import re
from dataclasses import dataclass, field
from datetime import date
from pathlib import Path

from .store import DataError, EngagementData, data_root, parse_date, using_azure
from .state import FollowUp

@dataclass
class Trigger:
    evidence_id: str
    reason: str


@dataclass
class AccountReview:
    account_id: str
    name: str
    owner: str
    goal: str
    triggers: list[Trigger] = field(default_factory=list)
    evidence: dict[str, str] = field(default_factory=dict)

    @property
    def needs_review(self) -> bool:
        return bool(self.triggers)


@dataclass
class Outcome:
    account_id: str
    disposition: str
    rationale: str
    evidence_ids: list[str]
    next_step: str = ""
    owner: str = ""
    due: str = ""


def build_worklist(
    data: EngagementData, as_of: date, follow_ups: list[FollowUp] | None = None
) -> list[AccountReview]:
    follow_ups = follow_ups or []
    """Apply the stage 2 rules to every account. The model never decides which accounts to skip."""
    reviews = []
    for account in sorted(data.accounts, key=lambda item: item.id):
        if account.status != "active":
            continue
        review = AccountReview(account.id, account.name, account.owner, account.goal)
        review.evidence[account.id] = (
            f"Account record: last engagement {account.last_engagement or 'unknown'}, "
            f"next engagement {account.next_engagement or 'none'}."
        )

        for commitment in data.commitments:
            if commitment.account_id != account.id:
                continue
            review.evidence[commitment.id] = (
                f"Commitment ({commitment.status}) owned by {commitment.owner}, "
                f"due {commitment.due}: {commitment.description}"
            )
            if commitment.status == "open" and parse_date(commitment.due, commitment.id) < as_of:
                review.triggers.append(
                    Trigger(commitment.id, f"Open commitment was due {commitment.due}.")
                )

        for follow_up in follow_ups:
            if follow_up.account_id != account.id:
                continue
            review.evidence[follow_up.id] = (
                f"Open follow-up owned by {follow_up.owner or 'nobody'}, "
                f"due {follow_up.due or 'with no date'}: {follow_up.description}"
            )
            if follow_up.due and parse_date(follow_up.due, follow_up.id) < as_of:
                review.triggers.append(
                    Trigger(follow_up.id, f"Open follow-up was due {follow_up.due}.")
                )

        for signal in data.signals:
            if signal.account_id != account.id:
                continue
            review.evidence[signal.id] = (
                f"{signal.metric} = {signal.value:g} (threshold {signal.threshold:g}) "
                f"on {signal.observed_on}: {signal.description}"
            )
            if signal.value >= signal.threshold:
                review.triggers.append(
                    Trigger(signal.id, f"{signal.metric} reached {signal.value:g}; threshold is {signal.threshold:g}.")
                )

        next_engagement = account.next_engagement
        if not next_engagement or parse_date(next_engagement, account.id) < as_of:
            review.triggers.append(Trigger(account.id, "No future engagement is scheduled."))

        reviews.append(review)
    return reviews


WAIT_REASON = "No overdue commitments, no signals at or above threshold, and a future engagement is scheduled."


def check_outcomes(worklist: list[AccountReview], outcomes: list[Outcome], as_of: date) -> list[str]:
    """Return every problem with the proposed outcomes. An empty list means they're valid."""
    problems = []
    expected = {review.account_id: review for review in worklist if review.needs_review}
    seen: set[str] = set()

    for outcome in outcomes:
        review = expected.get(outcome.account_id)
        if review is None:
            problems.append(f"{outcome.account_id}: not an account that needs review today.")
            continue
        if outcome.account_id in seen:
            problems.append(f"{outcome.account_id}: more than one outcome.")
            continue
        seen.add(outcome.account_id)

        unknown = [item for item in outcome.evidence_ids if item not in review.evidence]
        if unknown:
            problems.append(f"{outcome.account_id}: evidence {unknown} does not belong to this account.")
        if not outcome.evidence_ids:
            problems.append(f"{outcome.account_id}: cite at least one evidence id.")
        if not outcome.rationale.strip():
            problems.append(f"{outcome.account_id}: rationale is empty.")

        if outcome.disposition == "action":
            if not outcome.next_step.strip() or not outcome.owner.strip():
                problems.append(f"{outcome.account_id}: an action needs next_step and owner.")
            try:
                if parse_date(outcome.due, "due") < as_of:
                    problems.append(f"{outcome.account_id}: due date {outcome.due} is in the past.")
            except DataError as error:
                problems.append(f"{outcome.account_id}: {error}")
        elif outcome.disposition != "wait":
            problems.append(f"{outcome.account_id}: disposition must be 'action' or 'wait'.")

    for account_id in expected.keys() - seen:
        problems.append(f"{account_id}: missing an outcome.")
    return problems


def render_plan(worklist: list[AccountReview], outcomes: list[Outcome], as_of: date) -> str:
    by_account = {outcome.account_id: outcome for outcome in outcomes}
    lines = [f"# Engagement review for {as_of.isoformat()}", ""]
    for review in worklist:
        lines.append(f"## {review.name}")
        lines.append("")
        outcome = by_account.get(review.account_id)
        if outcome is None:
            lines += ["**No action needed.** " + WAIT_REASON, ""]
            continue
        if outcome.disposition == "action":
            lines.append(f"**Next step:** {outcome.next_step}")
            lines.append(f"- Owner: {outcome.owner}")
            lines.append(f"- Due: {outcome.due}")
        else:
            lines.append("**Wait for now.**")
        lines.append(f"- Why: {outcome.rationale}")
        lines.append("- Evidence:")
        lines.extend(f"  - {review.evidence[item]}" for item in outcome.evidence_ids)
        lines.append("")
    # Evidence descriptions and rationales can contain dates as well as the due field.
    def readable_date(match: re.Match[str]) -> str:
        try:
            day = parse_date(match.group(), "plan date")
        except DataError:
            return match.group()
        return f"{day:%b} {day.day}, {day.year}"

    return re.sub(r"\b\d{4}-\d{2}-\d{2}\b", readable_date, "\n".join(lines))


def write_plan(markdown: str, as_of: date) -> Path | str:
    """Save the plan and return where it went: a local path or a blob URL."""
    name = f"plan-{as_of.isoformat()}.md"
    if using_azure():
        from . import azure_storage

        return azure_storage.write_plan(markdown, name)
    folder = data_root() / "output"
    folder.mkdir(parents=True, exist_ok=True)
    path = folder / name
    path.write_text(markdown, encoding="utf-8")
    return path