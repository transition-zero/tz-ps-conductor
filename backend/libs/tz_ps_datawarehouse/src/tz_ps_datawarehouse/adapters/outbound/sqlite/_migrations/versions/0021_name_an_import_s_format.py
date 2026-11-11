"""name an import's format

Revision ID: 0021
Revises: 0020

An import before this revision read an upload staged as NetCDF, so it takes the NetCDF
format of its framework: `PyPSA` becomes `pypsa-netcdf`.
"""

from __future__ import annotations

import sqlalchemy as sa
from alembic import op

revision = "0021"
down_revision = "0020"
branch_labels = None
depends_on = None


def upgrade() -> None:
    with op.batch_alter_table("imports") as batch:
        batch.add_column(sa.Column("format", sa.String(), nullable=True))
    op.execute("UPDATE imports SET format = lower(framework) || '-netcdf'")
    with op.batch_alter_table("imports") as batch:
        batch.alter_column("format", existing_type=sa.String(), nullable=False)


def downgrade() -> None:
    with op.batch_alter_table("imports") as batch:
        batch.drop_column("format")
