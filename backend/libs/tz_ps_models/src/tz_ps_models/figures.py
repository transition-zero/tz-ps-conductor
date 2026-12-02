from __future__ import annotations

import hashlib
from dataclasses import dataclass

from tz_ps_models.grouped_values import Aggregate

MAX_FIGURE_ROWS = 64
"""A grouped figure's rows go in the version's metadata. Every network read answers that
document, so the row count must be bounded."""


@dataclass(frozen=True, kw_only=True)
class Figure:
    """A headline number a framework declares, worked out when a version is written and
    stored with it, so a reader answers one without running its expression."""

    name: str
    """Names the stored value and reaches a client, so it is a contract: a change to it
    makes every stored figure of the old name unreadable."""

    expression: str
    """A scalar figure's expression reduces its own cells. A grouped figure's must not. A
    reduction removes the component axis, and the query needs that axis to group the
    values, so ``aggregate`` reduces each group instead."""

    unit: str
    """The unit the expression's own answer is in. A value is never converted; a client
    scales it for display, as it shows a per-unit figure as a percentage."""

    is_result_figure: bool
    """Whether working it out reads what only a successful solve gives. False for an input
    figure, which the write of any version can work out."""

    group_by: str | None = None
    aggregate: Aggregate | None = None
    """How a grouped figure reduces each group. None for a scalar figure."""

    @property
    def is_grouped(self) -> bool:
        return self.group_by is not None

    def hash_expression(self) -> str:
        return hashlib.sha256(self.expression.encode()).hexdigest()
