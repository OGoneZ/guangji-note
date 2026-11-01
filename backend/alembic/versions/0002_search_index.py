"""Full-text search index over titles, transcripts and notes.

SQLite FTS5 is not guaranteed on every build, so the migration degrades to
"no index" and ``library_service.search_ids`` falls back to LIKE. The app works
either way; only ranking quality changes.

Revision ID: 0002_search_index
Revises: 0001_initial_schema
Create Date: 2026-11-01
"""

from alembic import op
import sqlalchemy as sa

revision = "0002_search_index"
down_revision = "0001_initial_schema"
branch_labels = None
depends_on = None


def _fts_available(connection) -> bool:
    try:
        connection.exec_driver_sql("CREATE VIRTUAL TABLE IF NOT EXISTS __fts_probe USING fts5(x)")
        connection.exec_driver_sql("DROP TABLE IF EXISTS __fts_probe")
        return True
    except sa.exc.DBAPIError:
        return False


_TRIGGERS = [
    """
    CREATE TRIGGER IF NOT EXISTS library_search_item_insert
    AFTER INSERT ON library_items BEGIN
      INSERT INTO library_search(item_id, title, author, body, note)
      VALUES (new.id, new.title, new.author, '', '');
    END
    """,
    """
    CREATE TRIGGER IF NOT EXISTS library_search_item_update
    AFTER UPDATE ON library_items BEGIN
      DELETE FROM library_search WHERE item_id = old.id;
      INSERT INTO library_search(item_id, title, author, body, note)
      SELECT new.id, new.title, new.author,
             COALESCE((SELECT full_text FROM transcripts WHERE item_id = new.id), ''),
             COALESCE((SELECT group_concat(content, ' ') FROM note_versions WHERE item_id = new.id), '');
    END
    """,
    """
    CREATE TRIGGER IF NOT EXISTS library_search_item_delete
    AFTER DELETE ON library_items BEGIN
      DELETE FROM library_search WHERE item_id = old.id;
    END
    """,
    """
    CREATE TRIGGER IF NOT EXISTS library_search_transcript_write
    AFTER INSERT ON transcripts BEGIN
      DELETE FROM library_search WHERE item_id = new.item_id;
      INSERT INTO library_search(item_id, title, author, body, note)
      SELECT i.id, i.title, i.author, new.full_text,
             COALESCE((SELECT group_concat(content, ' ') FROM note_versions WHERE item_id = new.item_id), '')
      FROM library_items i WHERE i.id = new.item_id;
    END
    """,
    """
    CREATE TRIGGER IF NOT EXISTS library_search_transcript_update
    AFTER UPDATE ON transcripts BEGIN
      DELETE FROM library_search WHERE item_id = new.item_id;
      INSERT INTO library_search(item_id, title, author, body, note)
      SELECT i.id, i.title, i.author, new.full_text,
             COALESCE((SELECT group_concat(content, ' ') FROM note_versions WHERE item_id = new.item_id), '')
      FROM library_items i WHERE i.id = new.item_id;
    END
    """,
    """
    CREATE TRIGGER IF NOT EXISTS library_search_note_insert
    AFTER INSERT ON note_versions BEGIN
      DELETE FROM library_search WHERE item_id = new.item_id;
      INSERT INTO library_search(item_id, title, author, body, note)
      SELECT i.id, i.title, i.author,
             COALESCE((SELECT full_text FROM transcripts WHERE item_id = new.item_id), ''),
             COALESCE((SELECT group_concat(content, ' ') FROM note_versions WHERE item_id = new.item_id), '')
      FROM library_items i WHERE i.id = new.item_id;
    END
    """,
]


def upgrade() -> None:
    connection = op.get_bind()
    if not _fts_available(connection):
        return

    connection.exec_driver_sql(
        """
        CREATE VIRTUAL TABLE IF NOT EXISTS library_search USING fts5(
          item_id UNINDEXED,
          title,
          author,
          body,
          note,
          tokenize = 'trigram'
        )
        """
    )
    for statement in _TRIGGERS:
        connection.exec_driver_sql(statement)


def downgrade() -> None:
    connection = op.get_bind()
    for name in (
        "library_search_item_insert",
        "library_search_item_update",
        "library_search_item_delete",
        "library_search_transcript_write",
        "library_search_transcript_update",
        "library_search_note_insert",
    ):
        connection.exec_driver_sql(f"DROP TRIGGER IF EXISTS {name}")
    connection.exec_driver_sql("DROP TABLE IF EXISTS library_search")
