# Copyright (c) Microsoft. All rights reserved.

"""Tools that create, read, update, and delete the customer records the web app shows.

Each tool writes the same rows and property names as the web app (stage 7), so a
change made in chat appears on the customer page and the other way around.
Optional arguments left as None aren't changed. Pass an empty string to clear text.
"""

import json
import uuid
from datetime import date
from typing import Annotated, Literal

from agent_framework import tool
from pydantic import Field

from engagement import state, store

AccountId = Annotated[str, Field(description="Account id from list_accounts.")]
Day = Annotated[str | None, Field(description="Date, YYYY-MM-DD.")]
OwnerNames = Annotated[
    list[str] | None,
    Field(description="Owner names. Use 'me' for the user. Names that match a contact on the account link to that contact."),
]


def _dump(value) -> str:
    return json.dumps(value, indent=2, default=str)


def _known_account(account_id: str) -> bool:
    return store.get_record("accounts", account_id) is not None


def _check_day(value: str | None, field: str) -> str | None:
    if value:
        store.parse_date(value, field)
    return value


def _changes(**values) -> dict:
    return {key: value for key, value in values.items() if value is not None}


def _owners(account_id: str, names: list[str]) -> tuple[list[dict], str]:
    """Turn owner names into the web app's owner objects and a display string."""
    contacts = {row.get("name", "").casefold(): row for row in store.list_related("contacts", account_id)}
    owners, labels = [], []
    for name in (name.strip() for name in names):
        if not name:
            continue
        if name.casefold() == "me":
            owners.append({"kind": "me"})
            labels.append("Me")
        elif contact := contacts.get(name.casefold()):
            owners.append({"kind": "contact", "contactId": contact["id"]})
            labels.append(contact["name"])
        else:
            owners.append({"kind": "person", "name": name})
            labels.append(name)
    return owners, ", ".join(labels)


def _save(name: str, record_id: str, changes: dict, what: str) -> str:
    if not changes:
        return f"Nothing to change on {what} {record_id}."
    saved = store.update_record(name, record_id, {**changes, "updated_at": state.utc_now()})
    return f"Unknown {what} {record_id!r}." if saved is None else f"Updated {what} {record_id}:\n{_dump(saved)}"


def _new_row(prefix: str, **values) -> dict:
    now = state.utc_now()
    return {"id": f"{prefix}-{uuid.uuid4().hex}", **values, "created_at": now, "updated_at": now}


# Accounts


@tool(approval_mode="never_require")
def update_account(
    account_id: AccountId,
    name: Annotated[str | None, Field(description="Customer display name.")] = None,
    owner: Annotated[str | None, Field(description="Person responsible for the account.")] = None,
    goal: Annotated[str | None, Field(description="What the team is trying to achieve.")] = None,
    status: Annotated[
        Literal["active", "on-hold", "archived"] | None, Field(description="Use 'archived' to archive a customer.")
    ] = None,
    milestone: Annotated[str | None, Field(description="Current milestone, such as 'Pilot'.")] = None,
    target_production_on: Day = None,
    last_engagement: Day = None,
    next_engagement: Day = None,
    website: Annotated[str | None, Field(description="Customer website URL.")] = None,
    summary: Annotated[str | None, Field(description="Engagement summary or key takeaways, markdown.")] = None,
    industry_summary: Annotated[str | None, Field(description="What the customer's business does.")] = None,
    industry_label_id: Annotated[str | None, Field(description="Label id from list_labels.")] = None,
) -> str:
    """Change a customer's details, status, milestone, dates, summary, or label."""
    try:
        for value, field in ((target_production_on, "target_production_on"), (last_engagement, "last_engagement"), (next_engagement, "next_engagement")):
            _check_day(value, field)
    except store.DataError as error:
        return str(error)
    if industry_label_id and store.get_record("labels", industry_label_id) is None:
        return f"Unknown label {industry_label_id!r}. Call list_labels."
    if name is not None and not name.strip():
        return "A customer needs a name."
    changes = _changes(
        name=name, owner=owner, goal=goal, status=status, milestone=milestone,
        target_production_on=target_production_on, last_engagement=last_engagement,
        next_engagement=next_engagement, website=website, summary=summary,
        industry_summary=industry_summary, industry_label_id=industry_label_id,
    )
    return _save("accounts", account_id, changes, "account")


@tool(approval_mode="never_require")
def delete_account(
    account_id: AccountId,
    confirmed: Annotated[bool, Field(description="True only after the user confirmed this permanent delete.")],
) -> str:
    """Permanently delete a customer and everything recorded for it. Prefer archiving."""
    if not confirmed:
        return "Ask the user to confirm the delete first, and suggest archiving instead."
    if not _known_account(account_id):
        return f"Unknown account {account_id!r}."
    counts = store.delete_account(account_id)
    removed = ", ".join(f"{count} {name}" for name, count in counts.items() if count and name != "accounts")
    return f"Deleted account {account_id}" + (f" and {removed}." if removed else ".")


# Notes and updates


@tool(approval_mode="never_require")
def list_notes(
    account_id: AccountId,
    kind: Annotated[Literal["note", "update"] | None, Field(description="Only this kind. Omit for both.")] = None,
) -> str:
    """List a customer's notes and status updates, newest first."""
    rows = [row for row in store.list_related("notes", account_id) if kind is None or row.get("kind") == kind]
    rows.sort(key=lambda row: (row.get("occurred_on", ""), row.get("created_at", "")), reverse=True)
    return _dump(rows)


@tool(approval_mode="never_require")
def add_note(
    account_id: AccountId,
    body: Annotated[str, Field(description="The note in the user's words, markdown allowed.")],
    kind: Annotated[Literal["note", "update"], Field(description="'update' for a status update, otherwise 'note'.")] = "note",
    occurred_on: Annotated[str | None, Field(description="Date it happened, YYYY-MM-DD. Omit for today.")] = None,
) -> str:
    """Record a note or status update on a customer's timeline."""
    if not _known_account(account_id):
        return f"Unknown account {account_id!r}; no note was saved."
    if not body.strip():
        return "The note is empty; nothing was saved."
    try:
        day = _check_day(occurred_on, "occurred_on") or date.today().isoformat()
    except store.DataError as error:
        return str(error)
    row = _new_row("note", account_id=account_id, kind=kind, body=body.strip(), occurred_on=day)
    store.add_related("notes", row)
    account = store.get_record("accounts", account_id)
    if account is None:
        raise store.DataError("The note was saved, but its customer could not be found.")
    return f"Saved {kind} for {account['name']}."


@tool(approval_mode="never_require")
def update_note(
    note_id: Annotated[str, Field(description="Note id from list_notes.")],
    body: Annotated[str | None, Field(description="New text.")] = None,
    kind: Annotated[Literal["note", "update"] | None, Field(description="New kind.")] = None,
    occurred_on: Day = None,
) -> str:
    """Edit a note or status update."""
    if body is not None and not body.strip():
        return "A note can't be empty. Use delete_note to remove it."
    try:
        _check_day(occurred_on, "occurred_on")
    except store.DataError as error:
        return str(error)
    return _save("notes", note_id, _changes(body=body and body.strip(), kind=kind, occurred_on=occurred_on), "note")


@tool(approval_mode="never_require")
def delete_note(note_id: Annotated[str, Field(description="Note id from list_notes.")]) -> str:
    """Delete a note or status update the user asked to remove."""
    return f"Deleted note {note_id}." if store.delete_record("notes", note_id) else f"Unknown note {note_id!r}."


# Contacts (stakeholders)


@tool(approval_mode="never_require")
def list_contacts(
    account_id: Annotated[str | None, Field(description="Account id. Omit to search every customer.")] = None,
    query: Annotated[str | None, Field(description="Text to match in name, role, email, or topics.")] = None,
) -> str:
    """List or search a customer's stakeholders."""
    rows = store.list_records("contacts", account_id)
    if query:
        needle = query.casefold()
        rows = [r for r in rows if any(needle in str(r.get(k, "")).casefold() for k in ("name", "role", "email", "topics"))]
    return _dump(sorted(rows, key=lambda row: row.get("name", "")))


@tool(approval_mode="never_require")
def add_contact(
    account_id: AccountId,
    name: Annotated[str, Field(description="Person's name.")],
    role: Annotated[str | None, Field(description="Job title or role in the engagement.")] = None,
    email: Annotated[str | None, Field(description="Email address.")] = None,
    topics: Annotated[str | None, Field(description="What this person cares about or owns.")] = None,
) -> str:
    """Add a stakeholder to a customer."""
    if not _known_account(account_id):
        return f"Unknown account {account_id!r}; no contact was saved."
    if not name.strip():
        return "A contact needs a name."
    row = _new_row("ct", account_id=account_id, name=name.strip(), **_changes(role=role, email=email, topics=topics))
    store.add_related("contacts", row)
    return f"Added contact {row['id']} ({row['name']}) to {account_id}."


@tool(approval_mode="never_require")
def update_contact(
    contact_id: Annotated[str, Field(description="Contact id from list_contacts.")],
    name: Annotated[str | None, Field(description="Person's name.")] = None,
    role: Annotated[str | None, Field(description="Job title or role.")] = None,
    email: Annotated[str | None, Field(description="Email address.")] = None,
    topics: Annotated[str | None, Field(description="What this person cares about or owns.")] = None,
) -> str:
    """Edit a stakeholder's details."""
    if name is not None and not name.strip():
        return "A contact needs a name."
    return _save("contacts", contact_id, _changes(name=name, role=role, email=email, topics=topics), "contact")


@tool(approval_mode="never_require")
def delete_contact(contact_id: Annotated[str, Field(description="Contact id from list_contacts.")]) -> str:
    """Remove a stakeholder the user asked to delete."""
    return f"Deleted contact {contact_id}." if store.delete_record("contacts", contact_id) else f"Unknown contact {contact_id!r}."


# Labels


@tool(approval_mode="never_require")
def list_labels() -> str:
    """List the industry labels that can be set on customers."""
    return _dump(sorted(store.list_records("labels"), key=lambda row: row.get("name", "")))


@tool(approval_mode="never_require")
def add_label(
    name: Annotated[str, Field(description="Label name, such as 'Retail'.")],
    description: Annotated[str | None, Field(description="What the label means.")] = None,
    color: Annotated[str, Field(description="Hex color, #rrggbb.")] = "#303f83",
) -> str:
    """Create an industry label."""
    if not name.strip():
        return "A label needs a name."
    existing = {row["id"] for row in store.list_records("labels")}
    now = state.utc_now()
    row = {"id": store.new_id("lbl", name, existing), "name": name.strip(), "color": color, "created_at": now, "updated_at": now}
    if description:
        row["description"] = description
    store.add_related("labels", row)
    return f"Added label {row['id']}."


@tool(approval_mode="never_require")
def update_label(
    label_id: Annotated[str, Field(description="Label id from list_labels.")],
    name: Annotated[str | None, Field(description="Label name.")] = None,
    description: Annotated[str | None, Field(description="What the label means.")] = None,
    color: Annotated[str | None, Field(description="Hex color, #rrggbb.")] = None,
) -> str:
    """Rename or recolor a label."""
    return _save("labels", label_id, _changes(name=name, description=description, color=color), "label")


@tool(approval_mode="never_require")
def delete_label(label_id: Annotated[str, Field(description="Label id from list_labels.")]) -> str:
    """Delete a label and remove it from the customers that use it."""
    if not store.delete_record("labels", label_id):
        return f"Unknown label {label_id!r}."
    cleared = [row["id"] for row in store.list_records("accounts") if row.get("industry_label_id") == label_id]
    for account_id in cleared:
        store.update_record("accounts", account_id, {"industry_label_id": "", "updated_at": state.utc_now()})
    return f"Deleted label {label_id}" + (f" and cleared it from {', '.join(cleared)}." if cleared else ".")


# Blockers


@tool(approval_mode="never_require")
def list_blockers(
    account_id: AccountId,
    include_resolved: Annotated[bool, Field(description="Include resolved blockers.")] = False,
) -> str:
    """List a customer's blockers."""
    rows = [row for row in store.list_related("blockers", account_id) if include_resolved or row.get("status") == "open"]
    return _dump(rows)


@tool(approval_mode="never_require")
def add_blocker(
    account_id: AccountId,
    title: Annotated[str, Field(description="Short description of what is blocking progress.")],
    details: Annotated[str | None, Field(description="Context, markdown.")] = None,
    ask: Annotated[str | None, Field(description="What the team needs to unblock it.")] = None,
    owners: OwnerNames = None,
) -> str:
    """Record a blocker on a customer."""
    if not _known_account(account_id):
        return f"Unknown account {account_id!r}; no blocker was saved."
    if not title.strip():
        return "A blocker needs a title."
    owner_rows, owner_text = _owners(account_id, owners or [])
    row = _new_row(
        "blk", account_id=account_id, title=title.strip(), status="open", owners=owner_rows,
        **_changes(details=details, ask=ask, owner=owner_text or None),
    )
    store.add_related("blockers", row)
    return f"Added blocker {row['id']} on {account_id}."


@tool(approval_mode="never_require")
def update_blocker(
    blocker_id: Annotated[str, Field(description="Blocker id from list_blockers.")],
    title: Annotated[str | None, Field(description="Short description.")] = None,
    details: Annotated[str | None, Field(description="Context, markdown.")] = None,
    ask: Annotated[str | None, Field(description="What the team needs.")] = None,
    owners: OwnerNames = None,
    status: Annotated[Literal["open", "resolved"] | None, Field(description="'resolved' when it no longer blocks.")] = None,
) -> str:
    """Edit, resolve, or reopen a blocker."""
    current = store.get_record("blockers", blocker_id)
    if current is None:
        return f"Unknown blocker {blocker_id!r}."
    changes = _changes(title=title, details=details, ask=ask, status=status)
    if owners is not None:
        changes["owners"], changes["owner"] = _owners(current["account_id"], owners)
    if status == "resolved" and current.get("status") != "resolved":
        changes["resolved_at"] = state.utc_now()
    elif status == "open" and current.get("status") == "resolved":
        changes["resolved_at"] = ""
    return _save("blockers", blocker_id, changes, "blocker")


@tool(approval_mode="never_require")
def delete_blocker(blocker_id: Annotated[str, Field(description="Blocker id from list_blockers.")]) -> str:
    """Delete a blocker the user asked to remove. Resolve it instead if it was fixed."""
    return f"Deleted blocker {blocker_id}." if store.delete_record("blockers", blocker_id) else f"Unknown blocker {blocker_id!r}."


# Follow-up details


@tool(approval_mode="never_require")
def get_follow_up(follow_up_id: Annotated[str, Field(description="Follow-up id.")]) -> str:
    """Return one follow-up with its steps and notes."""
    item = state.get_store().get(follow_up_id)
    if item is None:
        return f"Unknown follow-up {follow_up_id!r}."
    steps = [r for r in store.list_records("followupsteps") if r.get("followup_id") == follow_up_id]
    notes = [r for r in store.list_records("followupnotes") if r.get("followup_id") == follow_up_id]
    return _dump(
        {
            "follow_up": item.__dict__,
            "steps": sorted(steps, key=lambda r: r.get("position", 0)),
            "notes": sorted(notes, key=lambda r: r.get("created_at", "")),
        }
    )


@tool(approval_mode="never_require")
def update_follow_up(
    follow_up_id: Annotated[str, Field(description="Follow-up id.")],
    description: Annotated[str | None, Field(description="The agreed next step.")] = None,
    details: Annotated[str | None, Field(description="Context, markdown.")] = None,
    owners: OwnerNames = None,
    due: Day = None,
    status: Annotated[
        Literal["open", "closed"] | None,
        Field(description="'closed' when it's no longer needed. Use complete_follow_up when it's done."),
    ] = None,
) -> str:
    """Edit a follow-up, change its owners or due date, close it, or reopen it."""
    follow_ups = state.get_store()
    current = follow_ups.get(follow_up_id)
    if current is None:
        return f"Unknown follow-up {follow_up_id!r}."
    try:
        _check_day(due, "due")
    except store.DataError as error:
        return str(error)
    changes = _changes(description=description, details=details, due=due, status=status)
    if owners is not None:
        changes["owners"], changes["owner"] = _owners(current.account_id, owners)
    if status == "open":
        changes["completed_at"] = ""
    if not changes:
        return f"Nothing to change on follow-up {follow_up_id}."
    saved = follow_ups.update(follow_up_id, changes)
    return f"Updated follow-up {follow_up_id}:\n{_dump(saved.__dict__)}"


@tool(approval_mode="never_require")
def delete_follow_up(follow_up_id: Annotated[str, Field(description="Follow-up id.")]) -> str:
    """Delete a follow-up the user asked to remove, with its steps and notes."""
    return f"Deleted follow-up {follow_up_id}." if state.get_store().delete(follow_up_id) else f"Unknown follow-up {follow_up_id!r}."


@tool(approval_mode="never_require")
def add_follow_up_step(
    follow_up_id: Annotated[str, Field(description="Follow-up id.")],
    text: Annotated[str, Field(description="One checklist step.")],
) -> str:
    """Add a checklist step to a follow-up."""
    if state.get_store().get(follow_up_id) is None:
        return f"Unknown follow-up {follow_up_id!r}."
    steps = [r for r in store.list_records("followupsteps") if r.get("followup_id") == follow_up_id]
    position = max((int(r.get("position", 0)) + 1 for r in steps), default=0)
    row = {
        "id": f"step-{uuid.uuid4().hex}", "followup_id": follow_up_id, "text": text.strip(),
        "done": False, "position": position, "created_at": state.utc_now(),
    }
    store.add_related("followupsteps", row)
    return f"Added step {row['id']}."


@tool(approval_mode="never_require")
def update_follow_up_step(
    step_id: Annotated[str, Field(description="Step id from get_follow_up.")],
    text: Annotated[str | None, Field(description="New text.")] = None,
    done: Annotated[bool | None, Field(description="True when the step is finished.")] = None,
) -> str:
    """Edit a follow-up step or check it off."""
    changes = _changes(text=text, done=done)
    if not changes:
        return f"Nothing to change on step {step_id}."
    saved = store.update_record("followupsteps", step_id, changes)
    return f"Unknown step {step_id!r}." if saved is None else f"Updated step {step_id}."


@tool(approval_mode="never_require")
def delete_follow_up_step(step_id: Annotated[str, Field(description="Step id from get_follow_up.")]) -> str:
    """Remove a follow-up step."""
    return f"Deleted step {step_id}." if store.delete_record("followupsteps", step_id) else f"Unknown step {step_id!r}."


@tool(approval_mode="never_require")
def add_follow_up_note(
    follow_up_id: Annotated[str, Field(description="Follow-up id.")],
    body: Annotated[str, Field(description="Progress note, markdown.")],
) -> str:
    """Add a progress note to a follow-up."""
    if state.get_store().get(follow_up_id) is None:
        return f"Unknown follow-up {follow_up_id!r}."
    if not body.strip():
        return "The note is empty; nothing was saved."
    row = {"id": f"fnote-{uuid.uuid4().hex}", "followup_id": follow_up_id, "body": body.strip(), "created_at": state.utc_now()}
    store.add_related("followupnotes", row)
    return f"Added note {row['id']} to follow-up {follow_up_id}."


TOOLS = [
    update_account, delete_account,
    list_notes, add_note, update_note, delete_note,
    list_contacts, add_contact, update_contact, delete_contact,
    list_labels, add_label, update_label, delete_label,
    list_blockers, add_blocker, update_blocker, delete_blocker,
    get_follow_up, update_follow_up, delete_follow_up,
    add_follow_up_step, update_follow_up_step, delete_follow_up_step, add_follow_up_note,
]
