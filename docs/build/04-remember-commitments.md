# Stage 4: Remember commitments between reviews

**Status:** Guide written. The SQLite walkthrough hasn't been run end to end.

At the end of this stage, the local agent keeps the team's accepted follow-ups in a SQLite database under `ENGAGEMENT_DATA_ROOT/state/`. An open follow-up can trigger a later review; completing it stops it from triggering again.

The existing JSON files remain the source for accounts, signals, and source commitments. SQLite holds follow-ups the team explicitly accepts. A model proposal in a plan is not automatically saved as a commitment. The agent can't contact customers or perform the follow-up.

## Before you start

- Complete stage 2 and, if useful, stage 3. Have accounts, signals, and commitments in the active `ENGAGEMENT_DATA_ROOT`.
- Start from the repository root. The stage 2 agent source is under `src\agent-framework-agent-basic-responses`.
- This stage uses Python's built-in `sqlite3` module. No package install or Azure resource is needed.
- State, database backups, and plans contain customer information. Keep them outside the repository. See the [private data boundary](../private-data.md).

## Step 1: Back up the data folder

Back up the active data folder before changing the agent:

```powershell
$dataRoot = azd env get-value ENGAGEMENT_DATA_ROOT
if ($LASTEXITCODE -ne 0 -or -not $dataRoot) {
    throw "Set ENGAGEMENT_DATA_ROOT in the selected azd environment first."
}
$dataRoot = (Resolve-Path -LiteralPath $dataRoot).Path
$backup = Join-Path (Split-Path $dataRoot -Parent) ("engagement-backup-" + (Get-Date -Format "yyyyMMdd-HHmmss"))
Copy-Item -LiteralPath $dataRoot -Destination $backup -Recurse
"Backup: $backup"
```

Confirm the backup path printed outside the repository before continuing. This copy includes private data. Do not upload it or add it to Git.

## Step 2: Add the SQLite follow-up store

Create `src/agent-framework-agent-basic-responses/engagement/state.py`:

```python
"""SQLite storage for follow-ups accepted by the account team."""

import sqlite3
from contextlib import closing
from dataclasses import dataclass
from datetime import datetime, timezone
from pathlib import Path
from typing import Protocol


@dataclass
class FollowUp:
    id: str
    account_id: str
    description: str
    owner: str
    due: str
    status: str
    created_at: str
    completed_at: str | None


class FollowUpStore(Protocol):
    def list_open(self) -> list[FollowUp]: ...

    def add(
        self, follow_up_id: str, account_id: str, description: str, owner: str, due: str
    ) -> FollowUp: ...

    def complete(self, follow_up_id: str) -> FollowUp | None: ...


def _now() -> str:
    return datetime.now(timezone.utc).isoformat(timespec="seconds")


class SQLiteFollowUpStore:
    """Local implementation of the follow-up storage interface."""

    def __init__(self, path: Path):
        self.path = path
        self.path.parent.mkdir(parents=True, exist_ok=True)
        with closing(sqlite3.connect(self.path)) as connection, connection:
            connection.execute(
                """
                CREATE TABLE IF NOT EXISTS follow_ups (
                    id TEXT PRIMARY KEY,
                    account_id TEXT NOT NULL,
                    description TEXT NOT NULL,
                    owner TEXT NOT NULL,
                    due TEXT NOT NULL,
                    status TEXT NOT NULL CHECK (status IN ('open', 'done')),
                    created_at TEXT NOT NULL,
                    completed_at TEXT
                )
                """
            )

    def _connect(self) -> sqlite3.Connection:
        connection = sqlite3.connect(self.path)
        connection.row_factory = sqlite3.Row
        return connection

    @staticmethod
    def _record(row: sqlite3.Row) -> FollowUp:
        return FollowUp(**dict(row))

    def list_open(self) -> list[FollowUp]:
        with closing(self._connect()) as connection, connection:
            rows = connection.execute(
                "SELECT * FROM follow_ups WHERE status = 'open' ORDER BY due, id"
            ).fetchall()
        return [self._record(row) for row in rows]

    def add(
        self, follow_up_id: str, account_id: str, description: str, owner: str, due: str
    ) -> FollowUp:
        created_at = _now()
        with closing(self._connect()) as connection, connection:
            connection.execute(
                """
                INSERT INTO follow_ups
                    (id, account_id, description, owner, due, status, created_at, completed_at)
                VALUES (?, ?, ?, ?, ?, 'open', ?, NULL)
                """,
                (follow_up_id, account_id, description, owner, due, created_at),
            )
        return FollowUp(
            follow_up_id, account_id, description, owner, due, "open", created_at, None
        )

    def complete(self, follow_up_id: str) -> FollowUp | None:
        with closing(self._connect()) as connection, connection:
            connection.execute(
                """
                UPDATE follow_ups
                SET status = 'done', completed_at = ?
                WHERE id = ? AND status = 'open'
                """,
                (_now(), follow_up_id),
            )
            row = connection.execute(
                "SELECT * FROM follow_ups WHERE id = ?", (follow_up_id,)
            ).fetchone()
        return self._record(row) if row else None


def get_store(data_root: Path) -> FollowUpStore:
    """Select the local backend without exposing SQLite to review logic."""
    return SQLiteFollowUpStore(data_root / "state" / "engagement.sqlite3")
```

The `FollowUpStore` interface is the boundary between the agent and its state backend. A later stage can provide a shared backend without changing the review rules.

## Step 3: Make the review include overdue open follow-ups

Edit `src/agent-framework-agent-basic-responses/engagement/review.py`.

1. Import the `FollowUp` type:

    ```python
    from .state import FollowUp
    ```

2. Add `follow_ups` as an optional final argument to `build_worklist`, so the stage 2 tests and callers that don't supply state remain compatible:

    ```python
    def build_worklist(
        data: EngagementData, as_of: date, follow_ups: list[FollowUp] | None = None
    ) -> list[AccountReview]:
        follow_ups = follow_ups or []
    ```

    Keep the existing function body after this initialization.

3. Inside the account loop, after the existing commitment loop, add:

    ```python
    for follow_up in follow_ups:
        if follow_up.account_id != account.id:
            continue
        review.evidence[follow_up.id] = (
            f"Open follow-up owned by {follow_up.owner}, due {follow_up.due}: "
            f"{follow_up.description}"
        )
        if parse_date(follow_up.due, follow_up.id) < as_of:
            review.triggers.append(
                Trigger(follow_up.id, f"Open follow-up was due {follow_up.due}.")
            )
    ```

    Only open follow-ups are passed to this function. A due date equal to the review date is not overdue; this uses the same strict-before rule as stage 2 commitments.

## Step 4: Connect the store to the agent

Edit `src/agent-framework-agent-basic-responses/main.py`.

1. Update the import:

    ```python
    from engagement import review, state, store
    ```

2. Add `uuid` with the other imports:

    ```python
    import uuid
    ```

3. Add three tools after `add_commitment`. The state store receives a validated account ID and ISO date; suggestions from the model are never written here automatically.

    ```python
    @tool(approval_mode="never_require")
    def list_follow_ups() -> str:
        """List open follow-ups the team has explicitly accepted."""
        items = state.get_store(store.data_root()).list_open()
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
        saved = state.get_store(store.data_root()).add(
            follow_up_id, account_id, description, owner, due
        )
        return f"Saved follow-up {saved.id} for {saved.owner}, due {saved.due}."


    @tool(approval_mode="never_require")
    def complete_follow_up(
        follow_up_id: Annotated[str, Field(description="Follow-up id from the review.")],
    ) -> str:
        """Mark a follow-up done after the user confirms it is complete."""
        saved = state.get_store(store.data_root()).complete(follow_up_id)
        if saved is None:
            return f"No follow-up with id {follow_up_id!r} exists."
        return f"Follow-up {saved.id} is {saved.status}."
    ```

4. Change `get_review_worklist` to pass the state records to `build_worklist`:

    ```python
    worklist = review.build_worklist(
        store.load(), review_date, state.get_store(store.data_root()).list_open()
    )
    ```

5. Add these rules to `INSTRUCTIONS` under "Adding data":

    ```text
    Follow-ups: use list_follow_ups when asked what follow-ups are open. Only call
    add_follow_up when the user explicitly asks to save an agreed next step. A
    proposed plan action is not approval. Only call complete_follow_up when the
    user says the follow-up is complete. Never claim an action is complete based
    only on a model response.
    ```

6. Add the three tools to the `Agent` tools list:

    ```python
    list_follow_ups,
    add_follow_up,
    complete_follow_up,
    ```

    Leave the existing review tools and `save_review_plan` unchanged. Saving a plan records the review output; it doesn't turn every recommendation into an accepted follow-up.

## Step 5: Add focused tests

Create `src/agent-framework-agent-basic-responses/tests/test_state.py`:

```python
from engagement.state import SQLiteFollowUpStore


def test_follow_up_survives_a_new_store_instance(tmp_path):
    path = tmp_path / "state" / "engagement.sqlite3"
    first = SQLiteFollowUpStore(path)
    first.add("fup-1", "acct-1", "Send the usage summary", "Sam", "2026-12-20")

    second = SQLiteFollowUpStore(path)
    saved = second.list_open()

    assert [(item.id, item.owner, item.due) for item in saved] == [
        ("fup-1", "Sam", "2026-12-20")
    ]


def test_completing_follow_up_removes_it_from_open_list(tmp_path):
    state = SQLiteFollowUpStore(tmp_path / "engagement.sqlite3")
    state.add("fup-1", "acct-1", "Send the usage summary", "Sam", "2026-12-20")

    completed = state.complete("fup-1")

    assert completed is not None
    assert completed.status == "done"
    assert completed.completed_at
    assert state.list_open() == []


def test_completing_unknown_follow_up_is_reported(tmp_path):
    state = SQLiteFollowUpStore(tmp_path / "engagement.sqlite3")

    assert state.complete("fup-missing") is None
```

In `tests/test_review.py`, add `FollowUp` with the imports, then append this test. It checks that an open follow-up past due appears as a trigger, but one due on the review date does not:

```python
from engagement.state import FollowUp


@pytest.mark.parametrize(
    "due, should_trigger",
    [("2026-12-09", True), ("2026-12-10", False)],
)
def test_open_follow_up_triggers_only_when_past_due(data_root, due, should_trigger):
    follow_up = FollowUp(
        id="fup-test",
        account_id="acct-contoso",
        description="Send a usage summary",
        owner="Sam",
        due=due,
        status="open",
        created_at="2026-12-01T00:00:00+00:00",
        completed_at=None,
    )
    item = next(
        row
        for row in review.build_worklist(store.load(), AS_OF, [follow_up])
        if row.account_id == "acct-contoso"
    )

    assert ("fup-test" in triggers(item)) is should_trigger
```

Run the focused tests from the repository root:

```powershell
cd src\agent-framework-agent-basic-responses
uv run pytest -q
cd ..\..
```

Expected output includes the new tests and ends with `24 passed` or more if you added additional cases.

## Step 6: Verify persistence in Agent Inspector

1. Start the agent:

    ```powershell
    azd ai agent run
    ```

2. In Inspector, ask for a review. If you still have the stage 2 sample data, use `Create the engagement review as of 2026-12-10.` If you prepared private data in stage 3, use the review date you selected there.
3. Ask the agent to record a follow-up. With the stage 2 sample data, copy this text as written:

    ```text
    Record this agreed follow-up for account acct-adventure-works: send the usage summary. Owner: Sam Rivera. Due: 2026-12-11.
    ```

    With stage 3 private data, replace `acct-adventure-works` with an account ID from your plan. Confirm the agent returns a follow-up ID (it starts with `fup-`), and note it for step 5.

4. Stop the agent with `Ctrl+C`, start it again with `azd ai agent run`, and in Inspector ask:

    ```text
    List the open follow-ups.
    ```

    The same follow-up ID, owner, and due date should appear. This restart verifies that the record is in SQLite, not only in the conversation.

5. Tell the agent the follow-up is complete, replacing `<follow-up-id>` with the ID from step 3:

    ```text
    Mark follow-up <follow-up-id> as done. Sam sent the usage summary.
    ```

    Confirm it says the record is done, then stop and restart the agent once more.
6. Ask for the open follow-ups again. The completed item should no longer appear. Run a review dated `2026-12-12`; the completed follow-up must not appear as a trigger. Other sample or private inputs may still trigger the account.
7. Stop the agent with `Ctrl+C`.

The database is at `ENGAGEMENT_DATA_ROOT\state\engagement.sqlite3`. Keep it outside the repository and don't delete it to reset the sample: it contains the team's durable state. The backup from step 1 is the recovery copy for this stage.

## Check your work

Stage 4 is complete when:

- Tests pass without calling Foundry.
- An explicitly accepted follow-up remains after an agent restart.
- Completing the follow-up removes it from the open list and from later review triggers.
- A model proposal alone does not create a follow-up.
- The database remains under `ENGAGEMENT_DATA_ROOT`, outside the repository.

## Troubleshooting

| Problem | What to check |
|---|---|
| `no such table: follow_ups` | Confirm `state.get_store(store.data_root())` is used by the tools and review path. The store creates the table when initialized. |
| A follow-up isn't listed after restart | Confirm both runs used the same `azd` environment and `ENGAGEMENT_DATA_ROOT`. |
| A completed follow-up still triggers | Confirm `complete_follow_up` returned `done` and `get_review_worklist` passes only `list_open()` results to `build_worklist`. |
| SQLite reports `database is locked` | Stop duplicate local agent runs. This stage uses one local agent process at a time. |
| A plan proposal was saved as a follow-up without asking | Remove the automatic `add_follow_up` call. Only the user's explicit request should save an accepted action. |

## Costs and cleanup

SQLite has no service charge. Reviews in Inspector still call your Foundry model and incur its usual usage charges. The database and its backup are private state; keep them under your data-handling policy. Don't delete the database to reset sample inputs, because doing so also removes accepted follow-ups.

## Next

[Stage 5](05-deploy-to-foundry.md) deploys the agent to Foundry as a hosted agent and moves its data to Azure Table and Blob Storage, so it outlives any one session.

## Sources

- [Python `sqlite3` module](https://docs.python.org/3/library/sqlite3.html)
- [Decision 0002: Engagement state store](../decisions/0002-engagement-state-store.md)
