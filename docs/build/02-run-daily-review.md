# 2. Run a daily review on sample data

**Status:** Written. The code in this guide passes its offline tests; the local run against a Foundry model hasn't been tested end to end yet. Please report steps that differ from what you see.

## Goal

At the end of this step you have a hosted-agent project that runs on your machine and:

- Reads customer accounts, telemetry signals, and open commitments from `ENGAGEMENT_DATA_ROOT/inputs/`.
- Decides in code which accounts need attention today, so the model can't skip an account or invent a trigger.
- Asks the Foundry model for a next step, or a reason to wait, for each account that needs attention.
- Checks the model's proposals and writes the plan to `ENGAGEMENT_DATA_ROOT/output/plan-YYYY-MM-DD.md`.
- Adds new customers, signals, and commitments when you describe them in conversation, so you never edit the JSON by hand.

The agent doesn't send messages, schedule meetings, or remember anything between days. Later steps add those capabilities.

## How it fits together

```mermaid
flowchart LR
    user[You] -->|"Create today's review"| agent[Agent]
    agent -->|get_review_worklist| rules[Review rules in code]
    rules -->|reads| inputs[(inputs/*.json)]
    agent -->|proposes outcomes| model[Foundry model]
    agent -->|save_review_plan| check[Validation in code]
    check -->|valid| plan[(output/plan-YYYY-MM-DD.md)]
    check -->|problems| agent
```

The model is responsible for judgment: what to do next and why. Code is responsible for everything that must be correct every time: which accounts are reviewed, which evidence exists, and whether a proposal is complete.

## Prerequisites

- [Step 1](01-set-up-workspace.md) complete: tools signed in, a Foundry project with a chat model deployment, and `ENGAGEMENT_DATA_ROOT` set.
- [uv](https://docs.astral.sh/uv/getting-started/installation/). The scaffold uses it to manage Python 3.13 and dependencies, so you don't need to install Python separately.

All commands are PowerShell, run from the repository root unless a step says otherwise.

## Step 1: Scaffold the agent project

1. Start the interactive scaffold:

    ```powershell
    azd ai agent init
    ```

2. Answer the prompts:

    | Prompt | Choose |
    |---|---|
    | How to start | Start from a template |
    | Template | **Basic agent (Responses, Agent Framework, Python)** |
    | Azure subscription | The subscription that contains your step 1 Foundry project |
    | Foundry project | **Use an existing project**, then pick the project you created in step 1. Don't create a new one. |
    | Model deployment | **Use an existing deployment**, then pick the chat model deployment from step 1. Don't deploy a new model. |
    | Environment name | Accept the default, or enter a short name such as `dev` |

    `azd` saves the project endpoint and deployment name in `.azure/<environment>/.env`. Check them with `azd env get-values`; you don't need to copy them anywhere.

    Prompt wording can change between `azd` versions. If a prompt isn't listed here, accept the default.

3. Confirm the scaffold created these files:

    ```text
    azure.yaml                                      # azd project and agent definition
    .azure/<environment>/                           # Foundry settings for this machine (ignored by Git)
    src/agent-framework-agent-basic-responses/
        main.py                                     # agent entry point
        pyproject.toml, uv.lock                     # dependencies
        Dockerfile                                  # used when you deploy in step 5
    ```

    The scaffold may add a `[[tool.uv.index]]` section to `pyproject.toml` that points to Microsoft's package feed. Remove that entire section so the public sample uses public PyPI by default. Keep `uv.toml` as generated; it contains the system certificate setting. Then regenerate the lock from the repository root:

    ```powershell
    cd src\agent-framework-agent-basic-responses
    uv lock --default-index https://pypi.org/simple
    Select-String -Path uv.lock -Pattern 'packagefeedproxy.microsoft.io|pkgs.visualstudio.com'
    cd ..\..
    ```

    The `Select-String` command should return no matches. If it finds a Microsoft feed URL, don't commit the lock yet. The explicit index applies to this lock command only. It doesn't change your user-level `UV_DEFAULT_INDEX` setting.

4. Make sure Python build output and local settings stay out of Git. Add these lines to `.gitignore` at the repository root if they aren't already there:

    ```text
    .azure
    .venv/
    __pycache__/
    .pytest_cache/
    .env
    ```

5. From the repository root, save the private data folder from step 1 in the `azd` environment you selected during scaffolding:

    ```powershell
    if (-not $env:ENGAGEMENT_DATA_ROOT) {
        $env:ENGAGEMENT_DATA_ROOT = [Environment]::GetEnvironmentVariable("ENGAGEMENT_DATA_ROOT", "User")
    }
    if (-not $env:ENGAGEMENT_DATA_ROOT) {
        throw "Set ENGAGEMENT_DATA_ROOT as described in stage 1, step 2."
    }
    azd env set ENGAGEMENT_DATA_ROOT "$env:ENGAGEMENT_DATA_ROOT"
    ```

    `azd ai agent run` passes the saved path to the local agent. Keep the shell variable too: the PowerShell commands that copy sample data and open the plan use it directly.

6. Run the unchanged agent once to confirm the scaffold can reach your model:

    ```powershell
    azd ai agent run
    ```

    The first run installs dependencies and opens Agent Inspector in your browser. In Inspector, send `Say hello in five words.` A short reply confirms that the local run can reach your model with your Entra ID sign-in. Stop the agent with `Ctrl+C` in the terminal.

Run every command in the rest of this guide from the repository root unless a step says otherwise. Steps that need the agent folder use `cd` to enter it, then `cd ..\..` to return to the repository root.

## Step 2: Load the sample data

The repository includes synthetic data in `samples/data/`. All names and values are invented.

| File | Contains |
|---|---|
| `accounts.json` | Five accounts with an owner, a goal, and last and next engagement dates. |
| `signals.json` | Usage and support measurements, each with a threshold. |
| `commitments.json` | Things the team promised a customer, with a due date and status. |

Copy them into your private data folder:

1. Confirm that your terminal can see the data folder variable from step 1:

    ```powershell
    $env:ENGAGEMENT_DATA_ROOT
    ```

    This should print the folder path. If it prints nothing, the variable was saved for your user account but this terminal was opened before that. Load it into the current terminal:

    ```powershell
    $env:ENGAGEMENT_DATA_ROOT = [Environment]::GetEnvironmentVariable("ENGAGEMENT_DATA_ROOT", "User")
    $env:ENGAGEMENT_DATA_ROOT
    ```

    If it still prints nothing, go back to [Create your private data folder](01-set-up-workspace.md#step-2-create-your-private-data-folder). Editors such as VS Code keep the environment they started with, so restart the editor, not just its terminal, after setting the variable.

2. From the repository root, create the `inputs` folder if needed and copy the files:

    ```powershell
    $inputs = Join-Path $env:ENGAGEMENT_DATA_ROOT "inputs"
    New-Item -ItemType Directory -Force $inputs | Out-Null
    Copy-Item samples\data\*.json $inputs
    Get-ChildItem $inputs
    ```

You should see the three JSON files. The agent reads and updates the copies, never the files in the repository.

If you'd rather start with no data, skip this step. In step 7 you'll ask the agent to create customers for you, and it writes the files in the correct format.

The sample dates are fixed, so ask for the review **as of 2026-12-10** to get the expected results. On that date the rules select these accounts:

| Account | Needs attention because | Evidence id |
|---|---|---|
| Adventure Works | Usage drop is above threshold, and no future engagement is scheduled | `sig-adventure-works-usage`, `acct-adventure-works` |
| Contoso | Support tickets are above threshold | `sig-contoso-tickets` |
| Fabrikam | The security questionnaire was due 2026-12-05 and is still open | `cmt-fabrikam-security` |
| Tailwind Traders | Report errors are exactly at the threshold | `sig-tailwind-errors` |
| Northwind Traders | Nothing; the plan records a wait | |

Tailwind's completed training commitment is past due but doesn't count, because it's marked `done`.

## Step 3: Add the data store

This module reads and writes the three JSON files and rejects bad data with a clear message. It also refuses to run if `ENGAGEMENT_DATA_ROOT` is missing or points inside the repository, so customer data can't end up in a commit.

1. From the repository root, create the package folder:

    ```powershell
    New-Item -ItemType Directory -Force src\agent-framework-agent-basic-responses\engagement | Out-Null
    Set-Content src\agent-framework-agent-basic-responses\engagement\__init__.py '"""Engagement review logic for the persistent agent sample."""'
    ```

2. Create `src/agent-framework-agent-basic-responses/engagement/store.py` with this content:

    ```python
    """Read, validate, and update engagement data under ENGAGEMENT_DATA_ROOT/inputs."""

    import json
    import os
    import re
    from dataclasses import asdict, dataclass
    from datetime import date
    from pathlib import Path


    class DataError(ValueError):
        """Raised when engagement data is missing, malformed, or inconsistent."""


    @dataclass
    class Account:
        id: str
        name: str
        owner: str
        goal: str
        last_engagement: str
        next_engagement: str | None = None


    @dataclass
    class Signal:
        id: str
        account_id: str
        observed_on: str
        metric: str
        value: float
        threshold: float
        description: str


    @dataclass
    class Commitment:
        id: str
        account_id: str
        owner: str
        due: str
        description: str
        status: str = "open"


    @dataclass
    class EngagementData:
        accounts: list[Account]
        signals: list[Signal]
        commitments: list[Commitment]


    FILES = {"accounts": Account, "signals": Signal, "commitments": Commitment}


    def data_root() -> Path:
        """Return ENGAGEMENT_DATA_ROOT, refusing to use a folder inside the repository."""
        value = os.environ.get("ENGAGEMENT_DATA_ROOT")
        if not value:
            raise DataError("ENGAGEMENT_DATA_ROOT is not set. See stage 1, step 2.")
        root = Path(value).expanduser().resolve()
        repo = _repository_root()
        if repo and root.is_relative_to(repo):
            raise DataError(f"ENGAGEMENT_DATA_ROOT ({root}) is inside the repository ({repo}).")
        return root


    def _repository_root() -> Path | None:
        for parent in Path(__file__).resolve().parents:
            if (parent / "azure.yaml").exists() or (parent / ".git").exists():
                return parent
        return None


    def inputs_dir() -> Path:
        path = data_root() / "inputs"
        path.mkdir(parents=True, exist_ok=True)
        return path


    def parse_date(value: str, field: str) -> date:
        try:
            return date.fromisoformat(value)
        except (TypeError, ValueError):
            raise DataError(f"{field} must be a YYYY-MM-DD date, got {value!r}.") from None


    def load() -> EngagementData:
        folder = inputs_dir()
        loaded = {}
        for name, record_type in FILES.items():
            path = folder / f"{name}.json"
            if not path.exists():
                loaded[name] = []
                continue
            try:
                rows = json.loads(path.read_text(encoding="utf-8"))
            except json.JSONDecodeError as error:
                raise DataError(f"{path.name} is not valid JSON: {error}") from None
            if not isinstance(rows, list):
                raise DataError(f"{path.name} must contain a JSON list.")
            records = []
            for index, row in enumerate(rows):
                try:
                    records.append(record_type(**row))
                except TypeError as error:
                    raise DataError(f"{path.name} item {index}: {error}") from None
            loaded[name] = records
        data = EngagementData(**loaded)
        validate(data)
        return data


    def validate(data: EngagementData) -> None:
        ids: set[str] = set()
        for record in [*data.accounts, *data.signals, *data.commitments]:
            if not record.id:
                raise DataError(f"A {type(record).__name__.lower()} is missing its id.")
            if record.id in ids:
                raise DataError(f"Duplicate id {record.id!r}.")
            ids.add(record.id)

        account_ids = {account.id for account in data.accounts}
        for account in data.accounts:
            parse_date(account.last_engagement, f"{account.id}.last_engagement")
            if account.next_engagement:
                parse_date(account.next_engagement, f"{account.id}.next_engagement")
        for signal in data.signals:
            if signal.account_id not in account_ids:
                raise DataError(f"{signal.id} refers to unknown account {signal.account_id!r}.")
            parse_date(signal.observed_on, f"{signal.id}.observed_on")
        for commitment in data.commitments:
            if commitment.account_id not in account_ids:
                raise DataError(f"{commitment.id} refers to unknown account {commitment.account_id!r}.")
            parse_date(commitment.due, f"{commitment.id}.due")
            if commitment.status not in ("open", "done"):
                raise DataError(f"{commitment.id}.status must be 'open' or 'done'.")


    def save(data: EngagementData) -> None:
        validate(data)
        folder = inputs_dir()
        for name in FILES:
            rows = [asdict(record) for record in getattr(data, name)]
            (folder / f"{name}.json").write_text(json.dumps(rows, indent=2) + "\n", encoding="utf-8")


    def new_id(prefix: str, label: str, existing: set[str]) -> str:
        slug = re.sub(r"[^a-z0-9]+", "-", label.lower()).strip("-") or prefix
        candidate = f"{prefix}-{slug}"
        number = 2
        while candidate in existing:
            candidate = f"{prefix}-{slug}-{number}"
            number += 1
        return candidate


    def all_ids(data: EngagementData) -> set[str]:
        return {record.id for record in [*data.accounts, *data.signals, *data.commitments]}
    ```

What to notice:

- `load()` validates every file. A duplicate id, an unknown account reference, a malformed date, or a missing field stops the run instead of silently dropping a record.
- `save()` validates again before writing, so the agent's `add_` tools can't write data that `load()` would later reject.
- `new_id()` creates readable ids such as `acct-wide-world-importers`, which appear as evidence in the plan.

## Step 4: Add the review rules

This module decides which accounts need attention, checks the model's proposals, and writes the plan.

Create `src/agent-framework-agent-basic-responses/engagement/review.py`:

```python
"""Choose which accounts need attention, check proposed outcomes, and write the plan."""

from dataclasses import dataclass, field
from datetime import date
from pathlib import Path

from .store import DataError, EngagementData, data_root, parse_date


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


def build_worklist(data: EngagementData, as_of: date) -> list[AccountReview]:
    """Apply the stage 2 rules to every account. The model never decides which accounts to skip."""
    reviews = []
    for account in sorted(data.accounts, key=lambda item: item.id):
        review = AccountReview(account.id, account.name, account.owner, account.goal)
        review.evidence[account.id] = (
            f"Account record: last engagement {account.last_engagement}, "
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
        lines.append(f"## {review.name} (`{review.account_id}`)")
        lines.append("")
        outcome = by_account.get(review.account_id)
        if outcome is None:
            lines += ["**Wait.** " + WAIT_REASON, ""]
            continue
        if outcome.disposition == "action":
            lines.append(f"**Action:** {outcome.next_step}")
            lines.append(f"- Owner: {outcome.owner}")
            lines.append(f"- Due: {outcome.due}")
        else:
            lines.append("**Wait.**")
        lines.append(f"- Why: {outcome.rationale}")
        lines.append("- Evidence: " + ", ".join(f"`{item}`" for item in outcome.evidence_ids))
        lines.append("")
    return "\n".join(lines)


def write_plan(markdown: str, as_of: date) -> Path:
    folder = data_root() / "output"
    folder.mkdir(parents=True, exist_ok=True)
    path = folder / f"plan-{as_of.isoformat()}.md"
    path.write_text(markdown, encoding="utf-8")
    return path
```

The step 2 rules in `build_worklist()` are:

1. An **open commitment past its due date** needs attention.
2. A **signal at or above its threshold** needs attention.
3. An account with **no future engagement** needs attention.
4. Every other account gets a wait outcome written by code.

`check_outcomes()` rejects a proposal set unless every account that needs attention has exactly one outcome, every cited evidence id belongs to that account, and every action has a next step, an owner, and a due date on or after the review date. These rules are deliberately simple examples. Change them in this one file when you adapt the sample.

## Step 5: Give the agent its tools and instructions

Replace the contents of `src/agent-framework-agent-basic-responses/main.py`:

```python
# Copyright (c) Microsoft. All rights reserved.

import json
import os
from dataclasses import asdict
from datetime import date
from typing import Annotated, Literal

from agent_framework import Agent, tool
from agent_framework.foundry import FoundryChatClient
from agent_framework_foundry_hosting import ResponsesHostServer
from azure.identity import DefaultAzureCredential
from dotenv import load_dotenv
from pydantic import BaseModel, Field

from engagement import review, store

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
5. Reply with the saved plan.

Adding data: when the user describes a new customer, signal, or commitment, call
the matching add_ tool. Ask for any required value you don't have. Use
list_accounts to find account ids.

You can't send email, post messages, or schedule meetings.
""".strip()


def _review_date(as_of: str | None) -> date:
    return store.parse_date(as_of, "as_of") if as_of else date.today()


@tool(approval_mode="never_require")
def list_accounts() -> str:
    """List every account with its id, owner, and engagement dates."""
    data = store.load()
    return json.dumps([asdict(account) for account in data.accounts], indent=2)


@tool(approval_mode="never_require")
def add_account(
    name: Annotated[str, Field(description="Customer display name.")],
    owner: Annotated[str, Field(description="Person responsible for the account.")],
    goal: Annotated[str, Field(description="What the team is trying to achieve with this customer.")],
    last_engagement: Annotated[str, Field(description="Date of the last engagement, YYYY-MM-DD.")],
    next_engagement: Annotated[str | None, Field(description="Date of the next scheduled engagement, YYYY-MM-DD, if any.")] = None,
) -> str:
    """Add a customer account."""
    data = store.load()
    account = store.Account(
        id=store.new_id("acct", name, store.all_ids(data)),
        name=name,
        owner=owner,
        goal=goal,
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
def get_review_worklist(
    as_of: Annotated[str | None, Field(description="Review date, YYYY-MM-DD. Omit for today.")] = None,
) -> str:
    """Return the accounts that need a decision today, with their evidence."""
    review_date = _review_date(as_of)
    worklist = review.build_worklist(store.load(), review_date)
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
def save_review_plan(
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
    path = review.write_plan(markdown, review_date)
    return f"Saved {path}.\n\n{markdown}"


def main():
    model_name = os.getenv("AZURE_AI_MODEL_DEPLOYMENT_NAME") or os.getenv("FOUNDRY_MODEL_NAME")
    if not model_name:
        raise RuntimeError(
            "Model deployment name is not configured. Set "
            "AZURE_AI_MODEL_DEPLOYMENT_NAME or FOUNDRY_MODEL_NAME."
        )

    store.data_root()

    client = FoundryChatClient(
        project_endpoint=os.environ["FOUNDRY_PROJECT_ENDPOINT"],
        model=model_name,
        credential=DefaultAzureCredential(),
    )

    agent = Agent(
        client=client,
        instructions=INSTRUCTIONS,
        tools=[
            list_accounts,
            add_account,
            add_signal,
            add_commitment,
            get_review_worklist,
            save_review_plan,
        ],
        # History will be managed by the hosting infrastructure, thus there
        # is no need to store history by the service. Learn more at:
        # https://developers.openai.com/api/reference/resources/responses/methods/create
        default_options={"store": False},
    )

    server = ResponsesHostServer(agent)
    server.run()


if __name__ == "__main__":
    main()
```

The changes from the scaffold are:

- `INSTRUCTIONS` describes the daily review and how to add data.
- Six tools wrap the code in [Add the data store](#step-3-add-the-data-store) and [Add the review rules](#step-4-add-the-review-rules). `@tool(approval_mode="never_require")` lets the agent call them without asking you first. That's safe here because none of them contacts a customer. [Build step 9](09-add-work-context.md) requires approval for outreach.
- `save_review_plan` returns the list of problems instead of saving when validation fails. The instructions tell the model to fix them and try again.
- `main()` calls `store.data_root()` at startup, so a missing or unsafe `ENGAGEMENT_DATA_ROOT` fails immediately rather than on the first request.

The client setup, Entra ID credential, and `ResponsesHostServer` are unchanged from the scaffold.

## Step 6: Add and run the tests

The tests run the review rules against a copy of the sample data in a temporary folder. They don't call a model or Azure.

1. Add pytest as a development dependency. Run these commands from the repository root. `uv` adds pytest to the agent folder's `pyproject.toml` and `uv.lock`:

    ```powershell
    cd src\agent-framework-agent-basic-responses
    uv add --dev pytest
    cd ..\..
    ```

    The deployed container doesn't install development dependencies, so pytest stays out of the image. Afterward, `pyproject.toml` in the agent folder has a `[dependency-groups]` section that lists `pytest`.

2. Add this section to the end of `src/agent-framework-agent-basic-responses/pyproject.toml` so pytest can import the `engagement` package:

    ```toml
    [tool.pytest.ini_options]
    pythonpath = ["."]
    testpaths = ["tests"]
    ```

3. Create `src/agent-framework-agent-basic-responses/tests/test_review.py`:

    ```python
    import json
    import shutil
    from datetime import date
    from pathlib import Path

    import pytest

    from engagement import review, store

    SAMPLE_DATA = Path(__file__).resolve().parents[3] / "samples" / "data"
    AS_OF = date(2026, 12, 10)


    @pytest.fixture
    def data_root(tmp_path, monkeypatch):
        root = tmp_path / "engagement-data"
        shutil.copytree(SAMPLE_DATA, root / "inputs")
        monkeypatch.setenv("ENGAGEMENT_DATA_ROOT", str(root))
        return root


    def worklist():
        return {item.account_id: item for item in review.build_worklist(store.load(), AS_OF)}


    def triggers(item):
        return {trigger.evidence_id for trigger in item.triggers}


    def valid_outcomes():
        outcomes = []
        for item in worklist().values():
            if item.needs_review:
                outcomes.append(
                    review.Outcome(
                        account_id=item.account_id,
                        disposition="action",
                        rationale="Follow up on the triggering evidence.",
                        evidence_ids=[item.triggers[0].evidence_id],
                        next_step="Schedule a check-in.",
                        owner=item.owner,
                        due="2026-12-12",
                    )
                )
        return outcomes


    def test_sample_data_triggers(data_root):
        items = worklist()
        assert triggers(items["acct-contoso"]) == {"sig-contoso-tickets"}
        assert triggers(items["acct-fabrikam"]) == {"cmt-fabrikam-security"}
        assert triggers(items["acct-adventure-works"]) == {"sig-adventure-works-usage", "acct-adventure-works"}
        assert triggers(items["acct-tailwind"]) == {"sig-tailwind-errors"}, "a signal exactly at threshold triggers"
        assert not items["acct-northwind"].needs_review, "below threshold, nothing overdue, future meeting"


    def test_completed_commitment_is_not_overdue(data_root):
        assert "cmt-tailwind-training" not in triggers(worklist()["acct-tailwind"])


    def test_valid_outcomes_cover_every_account(data_root):
        outcomes = valid_outcomes()
        items = list(worklist().values())
        assert review.check_outcomes(items, outcomes, AS_OF) == []
        markdown = review.render_plan(items, outcomes, AS_OF)
        for item in items:
            assert markdown.count(f"(`{item.account_id}`)") == 1
        assert "**Wait.** " + review.WAIT_REASON in markdown


    @pytest.mark.parametrize(
        "change, expected",
        [
            ({"evidence_ids": ["sig-contoso-tickets"]}, "does not belong"),
            ({"evidence_ids": []}, "at least one evidence"),
            ({"owner": ""}, "needs next_step and owner"),
            ({"due": "2026-12-01"}, "in the past"),
            ({"due": "next week"}, "YYYY-MM-DD"),
            ({"disposition": "maybe"}, "must be 'action' or 'wait'"),
            ({"account_id": "acct-northwind"}, "not an account that needs review"),
        ],
    )
    def test_invalid_outcomes_are_rejected(data_root, change, expected):
        outcomes = valid_outcomes()
        fabrikam = next(item for item in outcomes if item.account_id == "acct-fabrikam")
        for key, value in change.items():
            setattr(fabrikam, key, value)
        problems = review.check_outcomes(list(worklist().values()), outcomes, AS_OF)
        assert any(expected in problem for problem in problems), problems


    def test_missing_and_duplicate_outcomes_are_rejected(data_root):
        outcomes = valid_outcomes()
        outcomes.append(outcomes[0])
        outcomes = [item for item in outcomes if item.account_id != "acct-tailwind"]
        problems = review.check_outcomes(list(worklist().values()), outcomes, AS_OF)
        assert any("more than one outcome" in problem for problem in problems)
        assert any("acct-tailwind: missing" in problem for problem in problems)


    @pytest.mark.parametrize(
        "file, edit, expected",
        [
            ("accounts", lambda rows: rows.append(dict(rows[0])), "Duplicate id"),
            ("signals", lambda rows: rows[0].update(account_id="acct-missing"), "unknown account"),
            ("commitments", lambda rows: rows[0].update(due="12/05/2026"), "YYYY-MM-DD"),
            ("accounts", lambda rows: rows[0].pop("owner"), "accounts.json item 0"),
        ],
    )
    def test_bad_input_fails_clearly(data_root, file, edit, expected):
        path = data_root / "inputs" / f"{file}.json"
        rows = json.loads(path.read_text())
        edit(rows)
        path.write_text(json.dumps(rows))
        with pytest.raises(store.DataError, match=expected):
            store.load()


    def test_added_records_are_saved(data_root):
        data = store.load()
        account_id = store.new_id("acct", "Wide World Importers", store.all_ids(data))
        data.accounts.append(store.Account(account_id, "Wide World Importers", "Sam Rivera", "Start a pilot.", "2026-12-01"))
        store.save(data)
        assert account_id == "acct-wide-world-importers"
        assert worklist()[account_id].needs_review, "a new account with no next engagement needs review"


    def test_data_root_is_required(monkeypatch):
        monkeypatch.delenv("ENGAGEMENT_DATA_ROOT", raising=False)
        with pytest.raises(store.DataError, match="not set"):
            store.data_root()


    def test_data_root_inside_repository_is_rejected(monkeypatch):
        monkeypatch.setenv("ENGAGEMENT_DATA_ROOT", str(Path(store.__file__).parent))
        with pytest.raises(store.DataError, match="inside the repository"):
            store.data_root()


    def test_plan_is_written_to_output(data_root):
        path = review.write_plan("# Plan\n", AS_OF)
        assert path == data_root.resolve() / "output" / "plan-2026-12-10.md"
    ```

4. Run the tests from the repository root:

    ```powershell
    cd src\agent-framework-agent-basic-responses
    uv run pytest -q
    cd ..\..
    ```

    Expected output ends with `19 passed`.

## Step 7: Run the agent and create a review

1. Start the agent from the repository root with the `azd` environment you configured in step 1:

    ```powershell
    azd ai agent run
    ```

    Agent Inspector opens in your browser. Keep the terminal running while you use Inspector.

2. In Inspector, send:

    ```text
    Create the engagement review as of 2026-12-10.
    ```

    The reply should contain the saved plan with an outcome for all five accounts. The model writes the next steps, so the wording varies between runs, but the accounts that need attention should match the table in step 2.

3. Open the plan from a second PowerShell terminal. If `ENGAGEMENT_DATA_ROOT` is empty there, load it as shown in step 2:

    ```powershell
    Get-Content "$env:ENGAGEMENT_DATA_ROOT\output\plan-2026-12-10.md"
    ```

4. In the same Inspector conversation, add a customer by describing it. Reply in the chat if the agent asks for details:

    ```text
    Add a customer: Wide World Importers, owned by Sam Rivera. Goal: start a pilot in January. Last met 2026-12-01; nothing scheduled yet.
    ```

    Then check that it was written:

    ```powershell
    Get-Content "$env:ENGAGEMENT_DATA_ROOT\inputs\accounts.json" | Select-String "Wide World"
    ```

5. In Inspector, send `Create the engagement review as of 2026-12-10.` again. Wide World Importers now needs attention because it has no future engagement. The new plan replaces the earlier file for the same date.

6. Stop the agent with `Ctrl+C` in the terminal.

## Check your work

Step 2 is complete when:

- `uv run pytest -q` passes in the service folder.
- The local agent writes `plan-2026-12-10.md` under `ENGAGEMENT_DATA_ROOT\output\` with one section for each account.
- The agent adds a customer that you describe, and the next review includes it.
- Nothing under `ENGAGEMENT_DATA_ROOT` appears in the repository. From the repository root, `git status --short` should list only the source, test, and `.gitignore` changes from this step.

## Troubleshooting

| Problem | What to check |
|---|---|
| The template isn't listed in `azd ai agent init` | Update `azd` and the Foundry extension (`azd update`, `azd extension upgrade --all`), then retry. |
| `ENGAGEMENT_DATA_ROOT is not set` when the agent starts | Run `azd env set ENGAGEMENT_DATA_ROOT "$env:ENGAGEMENT_DATA_ROOT"` in the same `azd` environment you use to run the agent. If the shell variable is empty, repeat step 1, item 5 to load it first. Then restart the agent. |
| `ENGAGEMENT_DATA_ROOT ... is inside the repository` | Set the shell variable to a folder outside the clone, repeat step 1, item 5 to save the new path in `azd`, then restart the agent. |
| The model call returns not found or unauthorized | Check that `azd env get-values` shows the expected project endpoint and `AZURE_AI_MODEL_DEPLOYMENT_NAME`, and that `az login` used the right tenant. See [run a hosted agent locally](https://learn.microsoft.com/azure/foundry/agents/how-to/run-hosted-agent-locally). |
| The reply says the plan wasn't saved | The model's proposals failed validation and it didn't recover. The reply lists the problems. Ask it to fix them, or run the request again with `--new-session`. |
| A tool reports `Duplicate id`, `unknown account`, or a date error | A JSON file in `inputs\` is invalid. Fix the file, or delete it and copy the sample again. Don't relax the validation. |
| `Address already in use` on port 8088 | Stop the earlier `azd ai agent run` with `Ctrl+C`. |

## Costs and cleanup

This step creates no Azure resources. Each review uses several model calls on your Foundry deployment, billed per use. Tests don't call the model.

To reset the sample, delete the files in `ENGAGEMENT_DATA_ROOT\inputs\` and `ENGAGEMENT_DATA_ROOT\output\`, then repeat step 2.

## Next

In step 3, [Use your own data privately](03-use-private-data.md), you'll run the same agent against a separate set of private inputs.

## Sources

- [Initialize a hosted agent project with `azd`](https://learn.microsoft.com/azure/foundry/agents/how-to/init-agent-project)
- [Run a hosted agent locally with `azd`](https://learn.microsoft.com/azure/foundry/agents/how-to/run-hosted-agent-locally)
- [Hosted agents in Microsoft Foundry](https://learn.microsoft.com/azure/foundry/agents/concepts/hosted-agents)
- [Microsoft Agent Framework](https://learn.microsoft.com/agent-framework/overview/)
- [Foundry hosted-agent samples](https://github.com/microsoft-foundry/foundry-samples/tree/main/samples/python/hosted-agents/agent-framework/responses)
