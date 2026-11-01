"""Schema bootstrap.

Alembic owns the schema: startup upgrades to head instead of create_all, so the
same migration path is used by tests, a fresh install and future upgrades.
"""

from pathlib import Path
import sys

from alembic import command
from alembic.config import Config

from app.db.engine import DATABASE_URL
from app.utils.logger import get_logger

logger = get_logger(__name__)

BACKEND_DIR = Path(__file__).resolve().parents[2]


def alembic_config() -> Config:
    config = Config(str(BACKEND_DIR / "alembic.ini"))
    config.set_main_option("script_location", str(BACKEND_DIR / "alembic"))
    config.set_main_option("sqlalchemy.url", DATABASE_URL)
    return config


def init_db():
    if str(BACKEND_DIR) not in sys.path:
        sys.path.insert(0, str(BACKEND_DIR))
    logger.info(f"alembic upgrade head → {DATABASE_URL}")
    command.upgrade(alembic_config(), "head")
