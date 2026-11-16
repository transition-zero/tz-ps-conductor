"""keep a version whose run is deleted

Revision ID: 0016
Revises: 0015

A saved version belongs to the warehouse, so it outlives the run that wrote it. The
foreign key took the default NO ACTION, so deleting that run raised instead.
"""

from __future__ import annotations

from alembic import op

revision = "0016"
down_revision = "0015"
branch_labels = None
depends_on = None

_CONSTRAINT = "fk_version_authoring_run_id"


def upgrade() -> None:
    op.drop_constraint(_CONSTRAINT, "version", type_="foreignkey")
    op.create_foreign_key(
        _CONSTRAINT, "version", "runs", ["authoring_run_id"], ["run_id"], ondelete="SET NULL"
    )


def downgrade() -> None:
    op.drop_constraint(_CONSTRAINT, "version", type_="foreignkey")
    op.create_foreign_key(_CONSTRAINT, "version", "runs", ["authoring_run_id"], ["run_id"])
