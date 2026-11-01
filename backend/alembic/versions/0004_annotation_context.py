"""Store highlight context so an annotation survives re-extraction.

Revision ID: 0004_annotation_context
Revises: 0003_annotations
Create Date: 2026-11-01
"""

from alembic import op
import sqlalchemy as sa

revision = "0004_annotation_context"
down_revision = "0003_annotations"
branch_labels = None
depends_on = None


def upgrade() -> None:
    with op.batch_alter_table("annotations") as batch:
        batch.add_column(sa.Column("char_start", sa.Integer(), nullable=False, server_default="0"))
        batch.add_column(sa.Column("char_end", sa.Integer(), nullable=False, server_default="0"))
        batch.add_column(sa.Column("context_before", sa.Text(), nullable=False, server_default=""))
        batch.add_column(sa.Column("context_after", sa.Text(), nullable=False, server_default=""))


def downgrade() -> None:
    with op.batch_alter_table("annotations") as batch:
        batch.drop_column("context_after")
        batch.drop_column("context_before")
        batch.drop_column("char_end")
        batch.drop_column("char_start")
