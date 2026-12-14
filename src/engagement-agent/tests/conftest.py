import pytest


@pytest.fixture(autouse=True)
def isolated_data_root(tmp_path, monkeypatch):
    """Keep every test out of the developer's real ENGAGEMENT_DATA_ROOT.

    Tests that need sample data or fake Azure tables set their own storage on top of this.
    """
    monkeypatch.setenv("ENGAGEMENT_DATA_ROOT", str(tmp_path / "isolated-data"))
    monkeypatch.delenv("ENGAGEMENT_STORAGE", raising=False)
