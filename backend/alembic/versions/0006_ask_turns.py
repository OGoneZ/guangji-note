"""Persist Q&A turns so a conversation survives the page.

Revision ID: 0006_ask_turns
Revises: 0005_body_text
Create Date: 2026-11-01
"""

import sqlalchemy as sa

from alembic import op

revision = "0006_ask_turns"
down_revision = "0005_body_text"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table(
        "ask_turns",
        sa.Column("id", sa.String(length=32), primary_key=True),
        sa.Column(
            "item_id",
            sa.String(length=32),
            sa.ForeignKey("library_items.id", ondelete="CASCADE"),
            nullable=False,
        ),
        sa.Column("role", sa.String(length=16), nullable=False, server_default="user"),
        sa.Column("content", sa.Text(), nullable=False, server_default=""),
        # Assistant turns only: what the player / reader can jump to.
        sa.Column("citations", sa.Text(), nullable=False, server_default="[]"),
        sa.Column("anchors", sa.Text(), nullable=False, server_default="[]"),
        sa.Column("created_at", sa.DateTime(), nullable=False),
    )
    op.create_index("ix_ask_turns_item_id", "ask_turns", ["item_id"])


def downgrade() -> None:
    op.drop_index("ix_ask_turns_item_id", table_name="ask_turns")
    op.drop_table("ask_turns")
