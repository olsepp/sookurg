"""add conversations.measurements (spec 11)

The finished lines and areas measured on the map of a saved chat, as one JSON object per
conversation (spec 11 §4.1). NULL means none; existing conversations start with none.

Revision ID: bed367873ff2
Revises: 70c2d8a5114c
Create Date: 2026-11-19 12:35:39.122481

"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

# revision identifiers, used by Alembic.
revision: str = "bed367873ff2"
down_revision: str | Sequence[str] | None = "70c2d8a5114c"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    """Upgrade schema."""
    op.add_column(
        "conversations",
        sa.Column("measurements", postgresql.JSONB(astext_type=sa.Text()), nullable=True),
    )


def downgrade() -> None:
    """Downgrade schema."""
    op.drop_column("conversations", "measurements")
