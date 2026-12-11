"""Read, validate, and update engagement data under ENGAGEMENT_DATA_ROOT/inputs."""

import json
import os
import re
from dataclasses import asdict, dataclass, fields
from datetime import date
from pathlib import Path


class DataError(ValueError):
    """Raised when engagement data is missing, malformed, or inconsistent."""


ACCOUNT_STATUSES = ("active", "on-hold", "archived")


@dataclass
class Account:
    id: str
    name: str
    owner: str = ""
    goal: str = ""
    last_engagement: str | None = None
    next_engagement: str | None = None
    # The web app (stage 7) sets this; the review only covers active accounts.
    status: str = "active"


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

# Customer-relationship records the web app manages (stage 7). The agent reads
# them as plain dictionaries; it doesn't validate or own their schema.
CRM_FILES = ("contacts", "notes", "blockers", "labels")

def using_azure() -> bool:
    return os.environ.get("ENGAGEMENT_STORAGE", "local").lower() == "azure"


def check_config() -> None:
    """Fail at startup if the selected storage backend is not configured."""
    if using_azure():
        from . import azure_storage

        azure_storage.check_config()
    else:
        data_root()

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


def read_rows(path: Path) -> list[dict]:
    """Read a JSON list of objects, or an empty list when the file doesn't exist."""
    if not path.exists():
        return []
    try:
        rows = json.loads(path.read_text(encoding="utf-8"))
    except json.JSONDecodeError as error:
        raise DataError(f"{path.name} is not valid JSON: {error}") from None
    if not isinstance(rows, list) or not all(isinstance(row, dict) for row in rows):
        raise DataError(f"{path.name} must contain a JSON list of objects.")
    return rows


def read_json_folder(folder: Path) -> EngagementData:
    loaded = {}
    for name, record_type in FILES.items():
        path = folder / f"{name}.json"
        known = {field.name for field in fields(record_type)}
        records = []
        for index, row in enumerate(read_rows(path)):
            # Extra properties belong to the web app; the agent ignores them.
            try:
                records.append(record_type(**{k: v for k, v in row.items() if k in known}))
            except TypeError as error:
                raise DataError(f"{path.name} item {index}: {error}") from None
        loaded[name] = records
    return EngagementData(**loaded)


def load() -> EngagementData:
    if using_azure():
        from . import azure_storage

        data = azure_storage.load()
    else:
        data = read_json_folder(inputs_dir())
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
        if not account.name:
            raise DataError(f"{account.id} is missing its name.")
        if account.status not in ACCOUNT_STATUSES:
            raise DataError(f"{account.id}.status must be one of {', '.join(ACCOUNT_STATUSES)}.")
        if account.last_engagement:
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
    if using_azure():
        from . import azure_storage

        azure_storage.save(data)
        return
    folder = inputs_dir()
    for name in FILES:
        path = folder / f"{name}.json"
        # Keep properties the agent doesn't model, such as a customer's milestone.
        existing = {row.get("id"): row for row in read_rows(path)}
        rows = [{**existing.get(record.id, {}), **asdict(record)} for record in getattr(data, name)]
        _write_rows(path, rows)


def _write_rows(path: Path, rows: list[dict]) -> None:
    path.write_text(json.dumps(rows, indent=2) + "\n", encoding="utf-8")


# Tables the agent edits as plain rows, so properties it doesn't model survive.
FOLLOW_UP_CHILD_TABLES = ("followupsteps", "followupnotes")
RECORD_TABLES = ("accounts", *CRM_FILES, *FOLLOW_UP_CHILD_TABLES)
# Rows that point at an account and go when the account is deleted.
ACCOUNT_CHILD_TABLES = ("signals", "commitments", *CRM_FILES[:3])


def _check_table(name: str) -> None:
    if name not in RECORD_TABLES:
        raise ValueError(f"Unknown table {name!r}.")


def list_records(name: str, account_id: str | None = None) -> list[dict]:
    """Return rows from accounts or a CRM table, optionally for one account."""
    _check_table(name)
    if using_azure():
        from . import azure_storage

        return azure_storage.list_records(name, account_id)
    rows = read_rows(inputs_dir() / f"{name}.json")
    return [row for row in rows if account_id is None or row.get("account_id") == account_id]


def list_related(name: str, account_id: str) -> list[dict]:
    """Return the CRM records (contacts, notes, blockers) for one account."""
    if name not in CRM_FILES:
        raise ValueError(f"Unknown CRM table {name!r}.")
    return list_records(name, account_id)


def get_record(name: str, record_id: str) -> dict | None:
    _check_table(name)
    if using_azure():
        from . import azure_storage

        return azure_storage.get_record(name, record_id)
    return next((row for row in read_rows(inputs_dir() / f"{name}.json") if row.get("id") == record_id), None)


def add_related(name: str, record: dict) -> None:
    """Append one CRM record. The caller supplies a unique id."""
    _check_table(name)
    if using_azure():
        from . import azure_storage

        azure_storage.add_related(name, record)
        return
    path = inputs_dir() / f"{name}.json"
    _write_rows(path, [*read_rows(path), record])


def update_record(name: str, record_id: str, changes: dict) -> dict | None:
    """Merge changes into one row and return it, or None if the row doesn't exist."""
    _check_table(name)
    if using_azure():
        from . import azure_storage

        return azure_storage.update_record(name, record_id, changes)
    path = inputs_dir() / f"{name}.json"
    rows = read_rows(path)
    for row in rows:
        if row.get("id") == record_id:
            row.update(changes)
            _write_rows(path, rows)
            return row
    return None


def delete_record(name: str, record_id: str) -> bool:
    _check_table(name)
    if using_azure():
        from . import azure_storage

        return azure_storage.delete_record(name, record_id)
    path = inputs_dir() / f"{name}.json"
    rows = read_rows(path)
    kept = [row for row in rows if row.get("id") != record_id]
    if len(kept) == len(rows):
        return False
    _write_rows(path, kept)
    return True


def delete_follow_up_children(follow_up_ids: list[str]) -> None:
    """Remove local steps and notes for deleted follow-ups."""
    for name in FOLLOW_UP_CHILD_TABLES:
        path = inputs_dir() / f"{name}.json"
        rows = read_rows(path)
        kept = [row for row in rows if row.get("followup_id") not in follow_up_ids]
        if len(kept) != len(rows):
            _write_rows(path, kept)


def delete_account(account_id: str) -> dict[str, int]:
    """Delete an account and every row that refers to it. Returns counts per table."""
    if using_azure():
        from . import azure_storage

        return azure_storage.delete_account(account_id)
    counts = {}
    for name in (*ACCOUNT_CHILD_TABLES, "accounts"):
        path = inputs_dir() / f"{name}.json"
        rows = read_rows(path)
        key = "id" if name == "accounts" else "account_id"
        kept = [row for row in rows if row.get(key) != account_id]
        counts[name] = len(rows) - len(kept)
        if counts[name]:
            _write_rows(path, kept)
    from . import state

    counts["followups"] = state.get_store().delete_for_account(account_id)
    return counts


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