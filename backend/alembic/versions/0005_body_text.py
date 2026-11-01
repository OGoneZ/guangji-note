"""Keep article body text in the DB so the search index survives item updates.

Revision ID: 0005_body_text
Revises: 0004_annotation_context
Create Date: 2026-11-01
"""

from alembic import op
import sqlalchemy as sa

revision = "0005_body_text"
down_revision = "0004_annotation_context"
branch_labels = None
depends_on = None


_TRIGGERS = [
    ("library_search_item_update", "AFTER UPDATE ON library_items", "new", "old"),
    ("library_search_item_insert", "AFTER INSERT ON library_items", "new", None),
    ("library_search_transcript_write", "AFTER INSERT ON transcripts", "new", None),
    ("library_search_transcript_update", "AFTER UPDATE ON transcripts", "new", None),
    ("library_search_note_insert", "AFTER INSERT ON note_versions", "new", None),
]


def _body_expr(row: str) -> str:
    # Transcript wins; article snapshots keep their text on the item row so a
    # plain title/star update can no longer blank the index.
    return (
        f"COALESCE(NULLIF((SELECT full_text FROM transcripts WHERE item_id = {row}.item_id), ''), "
        f"(SELECT body_text FROM library_items WHERE id = {row}.item_id), '')"
        if row == "new"
        else ""
    )


def upgrade() -> None:
    with op.batch_alter_table("library_items") as batch:
        batch.add_column(sa.Column("body_text", sa.Text(), nullable=False, server_default=""))

    connection = op.get_bind()
    try:
        connection.exec_driver_sql("SELECT 1 FROM library_search LIMIT 1")
    except sa.exc.DBAPIError:
        return  # FTS5 unavailable: nothing to rebuild

    for name, when, row, _old in _TRIGGERS:
        connection.exec_driver_sql(f"DROP TRIGGER IF EXISTS {name}")
        if name.startswith("library_search_transcript"):
            item_ref = "new.item_id"
        elif name == "library_search_note_insert":
            item_ref = "new.item_id"
        else:
            item_ref = "new.id"
        connection.exec_driver_sql(f"""
            CREATE TRIGGER {name}
            {when} BEGIN
              DELETE FROM library_search WHERE item_id = {item_ref};
              INSERT INTO library_search(item_id, title, author, body, note)
              SELECT i.id, i.title, i.author,
                     COALESCE(NULLIF((SELECT full_text FROM transcripts WHERE item_id = i.id), ''), i.body_text, ''),
                     COALESCE((SELECT group_concat(content, ' ') FROM note_versions WHERE item_id = i.id), '')
              FROM library_items i WHERE i.id = {item_ref};
            END
        """)


def downgrade() -> None:
    with op.batch_alter_table("library_items") as batch:
        batch.drop_column("body_text")
