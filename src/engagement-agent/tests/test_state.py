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