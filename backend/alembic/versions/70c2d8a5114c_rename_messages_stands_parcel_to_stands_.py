"""rename messages.stands_parcel to stands_scope (spec 07)

A message's stands now belong to a map scope (spec 07 §8.1) rather than one cadastral number:
``ky:<cadastral_id>`` for a unit, ``kinnistu:<property_id>`` for a property. Existing values
are unit numbers, so ``X`` becomes ``ky:X``. On downgrade, ``ky:X`` goes back to ``X`` and
property scopes, which have no single cadastral number, become NULL (their stand names are no
longer links then).

Revision ID: 70c2d8a5114c
Revises: d84437fc722c
Create Date: 2026-11-16 12:51:07.253412

"""

from collections.abc import Sequence

from alembic import op

# revision identifiers, used by Alembic.
revision: str = "70c2d8a5114c"
down_revision: str | Sequence[str] | None = "d84437fc722c"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    """Upgrade schema."""
    op.alter_column("messages", "stands_parcel", new_column_name="stands_scope")
    op.execute(
        "UPDATE messages SET stands_scope = 'ky:' || stands_scope WHERE stands_scope IS NOT NULL"
    )


def downgrade() -> None:
    """Downgrade schema."""
    op.execute(
        "UPDATE messages SET stands_scope = CASE WHEN stands_scope LIKE 'ky:%' "
        "THEN substr(stands_scope, 4) END WHERE stands_scope IS NOT NULL"
    )
    op.alter_column("messages", "stands_scope", new_column_name="stands_parcel")
