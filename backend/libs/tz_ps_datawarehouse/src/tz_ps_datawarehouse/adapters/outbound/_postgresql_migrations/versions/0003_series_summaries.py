"""series: the sum, the lowest and the highest number of each series row

Revision ID: 0003
Revises: 0002
"""

from __future__ import annotations

import sqlalchemy as sa
from alembic import op

revision = "0003"
down_revision = "0002"
branch_labels = None
depends_on = None

_SUMMARISE_SERIES = """
CREATE FUNCTION summarise_series() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.value_kind = 'series' THEN
    SELECT sum(number), min(number), max(number)
      INTO NEW.total, NEW.minimum, NEW.maximum
      FROM unnest(NEW."values") AS number;
  END IF;
  RETURN NEW;
END
$$
"""

_SUMMARISE_ON_INSERT = """
CREATE TRIGGER value_summarise_series BEFORE INSERT ON value
FOR EACH ROW EXECUTE FUNCTION summarise_series()
"""


def upgrade() -> None:
    for column in ("total", "minimum", "maximum"):
        op.add_column("value", sa.Column(column, sa.Double(), nullable=True))
    op.execute(_SUMMARISE_SERIES)
    op.execute(_SUMMARISE_ON_INSERT)


def downgrade() -> None:
    op.execute("DROP TRIGGER value_summarise_series ON value")
    op.execute("DROP FUNCTION summarise_series()")
    for column in ("maximum", "minimum", "total"):
        op.drop_column("value", column)
