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
    # Optional because follow-ups added in the web app (stage 7) may be undated.
    due: str | None
    status: str
    created_at: str
    completed_at: str | None


class FollowUpStore(Protocol):
    def list_open(self) -> list[FollowUp]: ...

    def add(
        self, follow_up_id: str, account_id: str, description: str, owner: str, due: str
    ) -> FollowUp: ...

    def complete(self, follow_up_id: str) -> FollowUp | None: ...

    def get(self, follow_up_id: str) -> FollowUp | None: ...

    def update(self, follow_up_id: str, changes: dict) -> FollowUp | None: ...

    def delete(self, follow_up_id: str) -> bool: ...

    def delete_for_account(self, account_id: str) -> int: ...


def utc_now() -> str:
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
        created_at = utc_now()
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

    # Columns the local store can change. Owner lists and details exist only in Azure.
    UPDATABLE = ("description", "owner", "due", "status", "completed_at")

    def get(self, follow_up_id: str) -> FollowUp | None:
        with closing(self._connect()) as connection, connection:
            row = connection.execute("SELECT * FROM follow_ups WHERE id = ?", (follow_up_id,)).fetchone()
        return self._record(row) if row else None

    def update(self, follow_up_id: str, changes: dict) -> FollowUp | None:
        columns = {key: value for key, value in changes.items() if key in self.UPDATABLE}
        if columns:
            assignments = ", ".join(f"{key} = ?" for key in columns)
            with closing(self._connect()) as connection, connection:
                connection.execute(
                    f"UPDATE follow_ups SET {assignments} WHERE id = ?", (*columns.values(), follow_up_id)
                )
        return self.get(follow_up_id)

    def delete(self, follow_up_id: str) -> bool:
        return self._delete_where("id", follow_up_id) > 0

    def delete_for_account(self, account_id: str) -> int:
        return self._delete_where("account_id", account_id)

    def _delete_where(self, column: str, value: str) -> int:
        from . import store

        with closing(self._connect()) as connection, connection:
            ids = [row["id"] for row in connection.execute(f"SELECT id FROM follow_ups WHERE {column} = ?", (value,))]
            connection.execute(f"DELETE FROM follow_ups WHERE {column} = ?", (value,))
        store.delete_follow_up_children(ids)
        return len(ids)

    def complete(self, follow_up_id: str) -> FollowUp | None:
        with closing(self._connect()) as connection, connection:
            connection.execute(
                """
                UPDATE follow_ups
                SET status = 'done', completed_at = ?
                WHERE id = ? AND status = 'open'
                """,
                (utc_now(), follow_up_id),
            )
            row = connection.execute(
                "SELECT * FROM follow_ups WHERE id = ?", (follow_up_id,)
            ).fetchone()
        return self._record(row) if row else None


def get_store() -> FollowUpStore:
    """Select the backend without exposing storage details to review logic."""
    from . import store

    if store.using_azure():
        from .azure_storage import TableFollowUpStore

        return TableFollowUpStore()
    return SQLiteFollowUpStore(store.data_root() / "state" / "engagement.sqlite3")