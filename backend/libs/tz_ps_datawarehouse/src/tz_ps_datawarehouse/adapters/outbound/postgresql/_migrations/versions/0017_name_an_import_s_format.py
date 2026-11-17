"""name an import's format

Revision ID: 0017
Revises: 0016

An import before this revision read an upload staged as NetCDF, so it takes the NetCDF
format of its framework: `PyPSA` becomes `pypsa-netcdf`.
"""

from __future__ import annotations

import sqlalchemy as sa
from alembic import op

revision = "0017"
down_revision = "0016"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column("imports", sa.Column("format", sa.Text(), nullable=True))
    op.execute("UPDATE imports SET format = lower(framework) || '-netcdf'")
    op.alter_column("imports", "format", existing_type=sa.Text(), nullable=False)


def downgrade() -> None:
    op.drop_column("imports", "format")
