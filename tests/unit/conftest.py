"""Unit test configuration.

Overrides the autouse isolate_database fixture from root conftest.py
for unit tests that don't need database isolation.
"""

import pytest


@pytest.fixture(autouse=True)
def isolate_database(monkeypatch):
    """Override the global fixture - unit tests mock everything and don't need DB isolation.

    The local price store stays off so mocked prices never reach a real database.
    """
    monkeypatch.setenv("STOCKAI_PRICE_STORE", "false")
    from stockai.config import get_settings
    from stockai.data import price_store

    get_settings.cache_clear()
    price_store.reset_price_store()
    yield
    price_store.reset_price_store()
    get_settings.cache_clear()


def _reset_db_singletons() -> None:
    from stockai.data import database as db_module
    from stockai.data.database import DatabaseManager

    if DatabaseManager._engine is not None:
        DatabaseManager._engine.dispose()
    if db_module._db_manager is not None and db_module._db_manager._engine is not None:
        db_module._db_manager._engine.dispose()
    DatabaseManager._instance = None
    DatabaseManager._engine = None
    DatabaseManager._SessionLocal = None
    db_module._db_manager = None


@pytest.fixture
def temp_db(monkeypatch, tmp_path):
    """A fresh SQLite database for this test only."""
    from stockai.config import get_settings

    monkeypatch.setenv("STOCKAI_DB_PATH", str(tmp_path / "test.db"))
    get_settings.cache_clear()
    _reset_db_singletons()
    yield tmp_path / "test.db"
    _reset_db_singletons()
    get_settings.cache_clear()
