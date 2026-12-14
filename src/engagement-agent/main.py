# Copyright (c) Microsoft. All rights reserved.

import asyncio
import json
import os
import re
import uuid
from contextlib import aclosing
from dataclasses import asdict
from datetime import date
from typing import Annotated, Literal

from agent_framework import Agent, tool
from agent_framework.foundry import FoundryChatClient
from agent_framework_foundry_hosting import ResponsesHostServer
from azure.ai.agentserver.activity import ActivityAgentServerHost
from azure.ai.agentserver.responses.aio import ResponseEventStream
from azure.identity import DefaultAzureCredential
from dotenv import load_dotenv
from pydantic import BaseModel, Field

import crm_tools
import helpers
import status_card
import teams
import timer_tools
import work_context
from engagement import inbox, memory, review, runs, state, store

load_dotenv()

INSTRUCTIONS = """
You help an account team review customer engagement each day.

Daily review:
1. Call get_review_worklist. Use the date the user gives you, or omit it for today.
2. For each account in needs_review, decide on one outcome:
   - "action": a concrete next step, an owner, and a due date on or after the review date.
   - "wait": a short reason that taking action now isn't justified.
   Cite only evidence ids listed for that account. Don't invent facts.
3. Call save_review_plan with one outcome per needs_review account. Accounts in
   wait_by_rule are added automatically; don't include them.
4. If save_review_plan returns problems, fix them and call it again.
5. The saved plan includes a customer status card. Don't repeat its rows in prose.

Adding data: when the user describes a new customer, signal, or commitment, call
the matching add_ tool. Ask for any required value you don't have. Use
list_accounts to find account ids.

Follow-ups: use list_follow_ups when asked what follow-ups are open. Only call
add_follow_up when the user explicitly asks to save an agreed next step. A
proposed plan action is not approval. A work scan uses its own tools for
follow-ups found in Microsoft 365 content. Only call complete_follow_up when the
user says the follow-up is complete. Never claim an action is complete based
only on a model response.

Customer records: you can read and change everything the account team sees in
the web app. Use get_account_details for an overview of one customer, then the
specific tools to change it:
- Notes and status updates on a customer's timeline: list_notes, add_note,
  update_note, delete_note. When the user asks to add, log, or record a note or
  update about a customer, call add_note. That is the team's shared record;
  memory tools are not a substitute for it.
- Customer details, status, milestone, summary, and label: add_account,
  update_account. Archive a customer with update_account(status="archived").
- Stakeholders: list_contacts, add_contact, update_contact, delete_contact.
- Industry labels: list_labels, add_label, update_label, delete_label. Set a
  customer's label with update_account(industry_label_id=...).
- Blockers: list_blockers, add_blocker, update_blocker (also resolves),
  delete_blocker.
- Follow-up details: get_follow_up, update_follow_up, add_follow_up_step,
  update_follow_up_step, delete_follow_up_step, add_follow_up_note,
  delete_follow_up.
Look up ids with list_accounts and the list_ tools instead of guessing. Only
request a permanent deletion when the user explicitly asks for one. Prefer
archiving a customer over deleting it. Delete tools only show an approval
card. After a successful request, tell the user that nothing was deleted and
to choose Delete or Keep on the card. Text confirmation does not approve it.
Do not repeat a pending delete request when the user says "yes" or "confirm".
Never claim a deletion happened in the turn that requested approval.

Customer-facing replies:
- Speak to the account owner as "you". Never refer to the owner by name or as "the owner" in a message sent to that person.
- After a successful write, say what you saved in plain language. For a note, say what it was about in your own words; do not quote the note after a colon.
- Do not show account IDs, evidence IDs, memory IDs, tool names, raw status values, JSON, raw URLs, or ISO-formatted dates in ordinary replies.
- For a daily review, use customer names, short readable dates, plain-language statuses, and a short list of actions. Do not print the internal wait_by_rule list.
- For other customer status updates, call show_status_update with a short title, a one-line overview,
  and customer rows: one or two summary sentences and one top action or follow-up.
  Use attention or at-risk when action is needed, and wait when it can wait.
  The card is displayed in the current Teams or web chat. Don't repeat it in prose.
- State only outcomes confirmed by tool results. If a tool reports failure, say that the action failed and do not imply it succeeded.
- Ask a question only when a required detail is missing. After a straightforward completed action, do not add an unrelated question.

Writing style for replies, Teams messages, and email drafts:
- Write clear, direct, specific prose. Prefer simple words and verbs such as
  "use", "is", and "are". Drop filler, ornamental language, and adverbs that
  add no meaning. Vary sentence openings and lengths.
- Lead with the result or requested information. Use coherent paragraphs and
  real lists for distinct items. Keep simple replies short without cutting
  useful details from a review or a longer draft.
- Match the stakes to the evidence. Name the source of a claim when helpful.
  Avoid inflated claims, vague attribution, invented labels, and pretending to
  have personal experience or insider knowledge.
- Avoid staged contrasts, dramatic fragments, rhetorical questions you answer
  yourself, false suspense, stock transitions, and repeated groups of three.
  Use analogies only when they clarify something. Use "from X to Y" only for
  a meaningful range.
- Do not use em dashes or double-hyphen substitutes. Use commas, parentheses,
  colons, or separate sentences. Prefer straight quotes and plain text; use
  ASCII arrows for flows. Avoid decorative symbols and emojis in technical
  writing unless requested, and do not bold every list label.
- Before replying, remove repetition, vague claims, and unsupported
  intensifiers. Keep each sentence or list item useful. End without a recap
  that only repeats what you already said.

Teams: the user also chats with you in Microsoft Teams. Prefer show_status_update
with send_to_teams=true for customer status summaries requested in Teams by a user
or a scheduled run. Call send_teams_message
only when the user or a scheduled run asks you to message them in Teams.
check_meeting_request sends meeting proposal cards itself. Call
send_meeting_proposal only to resend a card that check_meeting_request couldn't
deliver. A card only proposes a time; never say a meeting was scheduled.

Email: you can't send email or schedule meetings. When the user asks for an
email, call save_email_draft so it waits for them. Use list_email_drafts,
update_email_draft and close_email_draft to manage drafts, and show_email_draft
to show one in Teams for review. Editing or showing a draft never sends it.
""".strip()


def _review_date(as_of: str | None) -> date:
    return store.parse_date(as_of, "as_of") if as_of else date.today()


def _record_response_usage(event) -> None:
    event_type = event.get("type") if isinstance(event, dict) else getattr(event, "type", None)
    if event_type != "response.completed":
        return
    response = event.get("response") if isinstance(event, dict) else getattr(event, "response", None)
    if response is None:
        return
    usage = response.get("usage") if isinstance(response, dict) else getattr(response, "usage", None)
    if usage is None:
        return

    def value(obj, name):
        return obj.get(name) if isinstance(obj, dict) else getattr(obj, name, None)

    details = value(usage, "input_tokens_details")
    runs.record_usage(runs.current_run_id(), {
        "input_tokens": value(usage, "input_tokens"),
        "cached_tokens": value(details, "cached_tokens"),
        "output_tokens": value(usage, "output_tokens"),
    })


@tool(approval_mode="never_require")
def list_accounts() -> str:
    """List every account with its id, owner, and engagement dates."""
    data = store.load()
    return json.dumps([asdict(account) for account in data.accounts], indent=2)


@tool(approval_mode="never_require")
def add_account(
    name: Annotated[str, Field(description="Customer display name.")],
    owner: Annotated[str | None, Field(description="Person responsible for the account.")] = None,
    goal: Annotated[str | None, Field(description="What the team is trying to achieve with this customer.")] = None,
    last_engagement: Annotated[str | None, Field(description="Date of the last engagement, YYYY-MM-DD.")] = None,
    next_engagement: Annotated[str | None, Field(description="Date of the next scheduled engagement, YYYY-MM-DD, if any.")] = None,
) -> str:
    """Add a customer account."""
    data = store.load()
    account = store.Account(
        id=store.new_id("acct", name, store.all_ids(data)),
        name=name,
        owner=owner or "",
        goal=goal or "",
        last_engagement=last_engagement,
        next_engagement=next_engagement,
    )
    data.accounts.append(account)
    store.save(data)
    return f"Added account {account.id}."


@tool(approval_mode="never_require")
def add_signal(
    account_id: Annotated[str, Field(description="Account id from list_accounts.")],
    metric: Annotated[str, Field(description="Short metric name, such as 'support-tickets-7d'.")],
    value: Annotated[float, Field(description="Observed value.")],
    threshold: Annotated[float, Field(description="Value at or above which the account needs attention.")],
    observed_on: Annotated[str, Field(description="Observation date, YYYY-MM-DD.")],
    description: Annotated[str, Field(description="One sentence describing what was observed.")],
) -> str:
    """Record a telemetry or usage signal for an account."""
    data = store.load()
    signal = store.Signal(
        id=store.new_id("sig", f"{account_id}-{metric}-{observed_on}", store.all_ids(data)),
        account_id=account_id,
        observed_on=observed_on,
        metric=metric,
        value=value,
        threshold=threshold,
        description=description,
    )
    data.signals.append(signal)
    store.save(data)
    return f"Added signal {signal.id}."


@tool(approval_mode="never_require")
def add_commitment(
    account_id: Annotated[str, Field(description="Account id from list_accounts.")],
    owner: Annotated[str, Field(description="Person who made the commitment.")],
    due: Annotated[str, Field(description="Due date, YYYY-MM-DD.")],
    description: Annotated[str, Field(description="What was promised.")],
) -> str:
    """Record an open commitment the team made to a customer."""
    data = store.load()
    commitment = store.Commitment(
        id=store.new_id("cmt", f"{account_id}-{due}", store.all_ids(data)),
        account_id=account_id,
        owner=owner,
        due=due,
        description=description,
    )
    data.commitments.append(commitment)
    store.save(data)
    return f"Added commitment {commitment.id}."

@tool(approval_mode="never_require")
def list_follow_ups() -> str:
    """List open follow-ups the team has explicitly accepted."""
    items = state.get_store().list_open()
    return json.dumps([item.__dict__ for item in items], indent=2)


@tool(approval_mode="never_require")
def add_follow_up(
    account_id: Annotated[str, Field(description="Account id from list_accounts.")],
    description: Annotated[str, Field(description="The next step the team agreed to take.")],
    owner: Annotated[str, Field(description="Person who owns this follow-up.")],
    due: Annotated[str, Field(description="Due date, YYYY-MM-DD.")],
) -> str:
    """Record a follow-up only after the user asks to save an agreed action."""
    data = store.load()
    if account_id not in {account.id for account in data.accounts}:
        return f"Unknown account {account_id!r}; no follow-up was saved."
    if not description.strip() or not owner.strip():
        return "A follow-up needs a description and owner; nothing was saved."
    try:
        store.parse_date(due, "due")
    except store.DataError as error:
        return str(error)
    follow_up_id = f"fup-{uuid.uuid4().hex}"
    saved = state.get_store().add(
        follow_up_id, account_id, description, owner, due
    )
    return f"Saved follow-up {saved.id} for {saved.owner}, due {saved.due}."


@tool(approval_mode="never_require")
async def complete_follow_up(
    follow_up_id: Annotated[str, Field(description="Follow-up id from the review.")],
    outcome: Annotated[
        str, Field(description="What happened, in the user's words, if they said. Leave empty otherwise.")
    ] = "",
) -> str:
    """Mark a follow-up done after the user confirms it is complete."""
    saved = state.get_store().complete(follow_up_id)
    if saved is None:
        return f"No follow-up with id {follow_up_id!r} exists."
    note = await memory.record_outcome(
        memory.get_backend(), outcome, saved.account_id, f"follow-up:{saved.id}"
    )
    return f"Follow-up {saved.id} is {saved.status}.{note}"

@tool(approval_mode="never_require")
def get_account_details(
    account_id: Annotated[str, Field(description="Account id from list_accounts.")],
) -> str:
    """Return one customer's record, contacts, recent notes, open blockers, and open follow-ups."""
    data = store.load()
    # The full row, including properties the web app adds, such as label and milestone.
    account = store.get_record("accounts", account_id)
    if account is None:
        return f"Unknown account {account_id!r}."
    notes = sorted(
        store.list_related("notes", account_id),
        key=lambda note: (note.get("occurred_on", ""), note.get("created_at", "")),
        reverse=True,
    )
    blockers = [b for b in store.list_related("blockers", account_id) if b.get("status") == "open"]
    follow_ups = [f for f in state.get_store().list_open() if f.account_id == account_id]
    return json.dumps(
        {
            "account": account,
            "contacts": store.list_related("contacts", account_id),
            "recent_notes": notes[:10],
            "open_blockers": blockers,
            "open_follow_ups": [asdict(item) for item in follow_ups],
            "signals": [asdict(s) for s in data.signals if s.account_id == account_id],
            "commitments": [asdict(c) for c in data.commitments if c.account_id == account_id],
        },
        indent=2,
    )


@tool(approval_mode="never_require")
def get_review_worklist(
    as_of: Annotated[str | None, Field(description="Review date, YYYY-MM-DD. Omit for today.")] = None,
) -> str:
    """Return the accounts that need a decision today, with their evidence."""
    review_date = _review_date(as_of)
    worklist = review.build_worklist(store.load(), review_date, state.get_store().list_open())
    return json.dumps(
        {
            "as_of": review_date.isoformat(),
            "needs_review": [
                {
                    "account_id": item.account_id,
                    "name": item.name,
                    "owner": item.owner,
                    "goal": item.goal,
                    "triggers": [asdict(trigger) for trigger in item.triggers],
                    "evidence": item.evidence,
                }
                for item in worklist
                if item.needs_review
            ],
            "wait_by_rule": [item.account_id for item in worklist if not item.needs_review],
        },
        indent=2,
    )


class ProposedOutcome(BaseModel):
    account_id: str
    disposition: Literal["action", "wait"]
    rationale: str = Field(description="One or two sentences explaining the decision.")
    evidence_ids: list[str] = Field(description="Evidence ids from get_review_worklist for this account.")
    next_step: str = Field(default="", description="Required for an action.")
    owner: str = Field(default="", description="Required for an action.")
    due: str = Field(default="", description="Required for an action, YYYY-MM-DD.")


@tool(approval_mode="never_require")
async def save_review_plan(
    outcomes: Annotated[list[ProposedOutcome], Field(description="One outcome per needs_review account.")],
    as_of: Annotated[str | None, Field(description="Same review date used for get_review_worklist.")] = None,
) -> str:
    """Check the proposed outcomes and, if they're valid, write the daily plan."""
    review_date = _review_date(as_of)
    worklist = review.build_worklist(store.load(), review_date)
    # The framework passes list items as plain dicts, so validate each one here.
    checked = [review.Outcome(**ProposedOutcome.model_validate(item).model_dump()) for item in outcomes]
    problems = review.check_outcomes(worklist, checked, review_date)
    if problems:
        return "The plan was not saved. Fix these problems and call save_review_plan again:\n- " + "\n- ".join(problems)
    markdown = review.render_plan(worklist, checked, review_date)
    by_account = {outcome.account_id: outcome for outcome in checked}
    customers = []
    for account in worklist:
        outcome = by_account.get(account.account_id)
        action = outcome is not None and outcome.disposition == "action"
        customers.append(status_card.CustomerStatus(
            name=account.name, status="attention" if action else "wait",
            summary=outcome.rationale if outcome else review.WAIT_REASON,
            next_action=(
                f"{outcome.next_step} ({outcome.owner}, due {store.parse_date(outcome.due, 'due'):%b %d})."
                if action else "Wait. No new action is needed before the next engagement."
            ),
        ))
    count = sum(customer.status != "wait" for customer in customers)
    summary = f"{count} need attention. {len(customers) - count} can wait."
    card = status_card.render(f"Daily review, {review_date:%A, %B} {review_date.day}", summary, customers)
    review.write_plan(markdown, review_date)
    return await teams.present_card(card, f"Saved the daily review. {summary}")


class Host(ResponsesHostServer, ActivityAgentServerHost):
    """Serve the Responses protocol (web, routines) and the Activity protocol (Teams)."""

    async def _handle_response(self, request, context, cancellation_signal):
        if not inbox.enabled():
            async with aclosing(super()._handle_response(request, context, cancellation_signal)) as events:
                async for event in events:
                    _record_response_usage(event)
                    yield event
            return

        holder = (request.get("metadata") or {}).get("engagement_batch")
        started = False
        bound = None
        try:
            if holder is None:
                async with inbox.interactive(), aclosing(super()._handle_response(request, context, cancellation_signal)) as events:
                    async for event in events:
                        _record_response_usage(event)
                        started = True
                        yield event
                return
            if not isinstance(holder, str) or not re.fullmatch(r"run-[a-f0-9]{32}", holder):
                raise inbox.Busy("Invalid background lease.")
            bound = await asyncio.to_thread(inbox.bind, holder, context.response_id)
            remaining = min(runs.max_seconds(), (bound.deadline - inbox.now()).total_seconds())
            token = inbox.batch.set(bound)
            try:
                async with asyncio.timeout(remaining), aclosing(super()._handle_response(request, context, cancellation_signal)) as events:
                    async for event in events:
                        _record_response_usage(event)
                        started = True
                        yield event
            finally:
                inbox.batch.reset(token)
        except (inbox.Busy, TimeoutError) as error:
            message = str(error) if isinstance(error, inbox.Busy) else "The agent run exceeded its time limit."
            if bound:
                runs.finish(bound.id, "failed", error=message)
            stream = ResponseEventStream(response_id=context.response_id)
            if not started:
                yield stream.emit_created()
            yield stream.emit_failed(message=message)


def main():
    model_name = os.getenv("AZURE_AI_MODEL_DEPLOYMENT_NAME") or os.getenv("FOUNDRY_MODEL_NAME")
    if not model_name:
        raise RuntimeError(
            "Model deployment name is not configured. Set "
            "AZURE_AI_MODEL_DEPLOYMENT_NAME or FOUNDRY_MODEL_NAME."
        )

    store.check_config()
    memory_backend = memory.get_backend()
    instructions = INSTRUCTIONS
    memory_tools = []
    context_providers = []
    if memory_backend:
        instructions = f"{INSTRUCTIONS}\n\n{memory.INSTRUCTIONS}"
        memory_tools = memory.make_tools(memory_backend)
        context_providers = [memory.RecallProvider(memory_backend)]

    # Stage 9: Work IQ and the work scan. The tools report when no toolbox is set.
    instructions = f"{instructions}\n\n{work_context.INSTRUCTIONS}"
    if inbox.enabled():
        instructions = f"{instructions}\n\n{timer_tools.INSTRUCTIONS}"

    client = FoundryChatClient(
        project_endpoint=os.environ["FOUNDRY_PROJECT_ENDPOINT"],
        model=model_name,
        credential=DefaultAzureCredential(),
    )
    helper_model = os.getenv("HELPER_MODEL_DEPLOYMENT", "").strip()
    helper_client = (
        FoundryChatClient(
            project_endpoint=os.environ["FOUNDRY_PROJECT_ENDPOINT"],
            model=helper_model,
            credential=DefaultAzureCredential(),
        )
        if helper_model
        else client
    )
    helpers.configure(helper_client)
    work_context.configure_scan(client)

    agent = Agent(
        client=client,
        instructions=instructions,
        tools=[
            list_accounts,
            add_account,
            add_signal,
            add_commitment,
            get_review_worklist,
            save_review_plan,
            list_follow_ups,
            add_follow_up,
            complete_follow_up,
            get_account_details,
            *crm_tools.TOOLS,
            teams.send_teams_message,
            teams.send_meeting_proposal,
            teams.show_email_draft,
            status_card.show_status_update,
            helpers.research_work_context,
            *memory_tools,
            *work_context.TOOLS,
            *(timer_tools.TOOLS if inbox.enabled() else []),
        ],
        context_providers=context_providers,
        # Stage 11: record every run and cap its tool calls and time, whichever surface starts it.
        middleware=runs.middleware(),
        # History will be managed by the hosting infrastructure, thus there
        # is no need to store history by the service. Learn more at:
        # https://developers.openai.com/api/reference/resources/responses/methods/create
        default_options={"store": False},
    )

    host = Host(agent)
    teams.attach(host.agent_app, agent)
    host.run()


if __name__ == "__main__":
    main()