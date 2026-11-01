"""Paragraph-level highlights for article reading.

Revision ID: 0003_annotations
Revises: 0002_search_index
Create Date: 2026-11-01
"""

from alembic import op
import sqlalchemy as sa

revision = "0003_annotations"
down_revision = "0002_search_index"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table(
        "annotations",
        sa.Column("id", sa.String(length=32), primary_key=True),
        sa.Column(
            "item_id",
            sa.String(length=32),
            sa.ForeignKey("library_items.id", ondelete="CASCADE"),
            nullable=False,
        ),
        # "block" + block_id keeps the anchor stable across re-renders and
        # font-size changes; the raw text is kept for export and search.
        sa.Column("kind", sa.String(length=16), nullable=False, server_default="block"),
        sa.Column("block_id", sa.String(length=32), nullable=False),
        sa.Column("quote", sa.Text(), nullable=False, server_default=""),
        sa.Column("note", sa.Text(), nullable=False, server_default=""),
        sa.Column("created_at", sa.DateTime(), nullable=False),
    )
    op.create_index("ix_annotations_item_id", "annotations", ["item_id"])


def downgrade() -> None:
    op.drop_index("ix_annotations_item_id", table_name="annotations")
    op.drop_table("annotations")
