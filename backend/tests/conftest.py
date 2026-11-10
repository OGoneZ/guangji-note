"""Shared test environment and fixtures.

The app engine reads DATABASE_URL at import time, so point it at a throwaway
file before any test module imports ``app.*``. Without this a test run would
write to the repo working directory.
"""

from contextlib import asynccontextmanager
import os
from pathlib import Path
import sys
import tempfile

if os.getenv("TEST_DATABASE_READY") != "1":
    _db_dir = Path(tempfile.mkdtemp(prefix="guangji-tests-"))
    # A developer may have exported their real database URL. Tests must never
    # inherit it unless an explicitly prepared test environment opts in.
    os.environ["DATABASE_URL"] = f"sqlite:///{_db_dir / 'test.db'}"
    # Keep archive/work scratch out of the repo during tests.
    os.environ["LIBRARY_ARCHIVE_DIR"] = str(_db_dir / "archive")
    os.environ["LIBRARY_WORK_DIR"] = str(_db_dir / "work")
    os.environ["TEST_DATABASE_READY"] = "1"

BACKEND_DIR = Path(__file__).resolve().parents[1]
if str(BACKEND_DIR) not in sys.path:
    sys.path.insert(0, str(BACKEND_DIR))

import pytest  # noqa: E402
from alembic import command  # noqa: E402
from alembic.config import Config  # noqa: E402


def _migrate(url: str) -> None:
    config = Config(str(BACKEND_DIR / "alembic.ini"))
    config.set_main_option("script_location", str(BACKEND_DIR / "alembic"))
    config.set_main_option("sqlalchemy.url", url)
    command.upgrade(config, "head")


@pytest.fixture(scope="session", autouse=True)
def _schema():
    """Every test module runs against a schema built by the real migrations."""
    _migrate(os.environ["DATABASE_URL"])


@pytest.fixture()
def client(monkeypatch):
    from app.services import archive_service
    # Metadata is an external boundary, just like downloads and inference.
    monkeypatch.setattr(archive_service, "fetch_metadata", lambda *_: {})
    from fastapi.testclient import TestClient

    from app import create_app
    from app.db.engine import engine
    from app.db.models.library import (
        AskTurn,
        Asset, Collection, ItemCollection, ItemProgress, ItemSource, ItemTag,
        Job, LibraryItem, LibrarySetting, NoteVersion, PersonalNote, Tag, Transcript,
    )

    with engine.begin() as connection:
        for model in (ItemTag, Tag, ItemCollection, Collection, ItemProgress,
                      PersonalNote, NoteVersion, Transcript, Job, Asset, AskTurn,
                      ItemSource, LibraryItem, LibrarySetting):
            connection.exec_driver_sql(f"DELETE FROM {model.__tablename__}")

    @asynccontextmanager
    async def lifespan(_app):
        yield

    app = create_app(lifespan)
    with TestClient(app) as test_client:
        yield test_client
