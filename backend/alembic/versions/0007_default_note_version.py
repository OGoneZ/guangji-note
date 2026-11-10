"""Store the preferred note version for each library item."""

import sqlalchemy as sa

from alembic import op

revision = "0007_default_note_version"
down_revision = "0006_ask_turns"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column("library_items", sa.Column("default_note_version_id", sa.String(32), nullable=True))


def downgrade() -> None:
    op.drop_column("library_items", "default_note_version_id")
