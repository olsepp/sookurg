"""messages.role may be 'map': map notes (spec 15)

An opening on the map ("Ava kogu kinnistu" / "Ava katastriüksus") in a saved chat is stored as
a message with role ``map``: ``content`` is the note's text, ``map_events`` the opened map
(spec 15 §5.4). On downgrade the map notes are deleted, then the old check is restored.

Revision ID: c3a91f0d5e27
Revises: bed367873ff2
Create Date: 2026-12-21 12:00:00.000000

"""

from collections.abc import Sequence

from alembic import op

# revision identifiers, used by Alembic.
revision: str = "c3a91f0d5e27"
down_revision: str | Sequence[str] | None = "bed367873ff2"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    """Upgrade schema."""
    op.drop_constraint(op.f("ck_messages_role"), "messages", type_="check")
    op.create_check_constraint(
        op.f("ck_messages_role"), "messages", "role IN ('user', 'assistant', 'map')"
    )


def downgrade() -> None:
    """Downgrade schema."""
    op.execute("DELETE FROM messages WHERE role = 'map'")
    op.drop_constraint(op.f("ck_messages_role"), "messages", type_="check")
    op.create_check_constraint(
        op.f("ck_messages_role"), "messages", "role IN ('user', 'assistant')"
    )
