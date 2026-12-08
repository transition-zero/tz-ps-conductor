from __future__ import annotations

import hashlib
from dataclasses import dataclass

from tz_ps_models.errors import UndeclarableFigureError
from tz_ps_models.grouped_values import Aggregate

MAX_FIGURE_ROWS = 64
"""A grouped figure's rows go in the version's metadata. Every network read answers that
document, so the row count must be bounded."""


@dataclass(frozen=True, kw_only=True)
class Figure:
    """A headline number a framework declares, worked out when a version is written and
    stored with it, so a reader answers one without running its expression.

    A framework that declares an input figure must take the rows it reads, their values and
    their group keys from the stored attributes of the component types the expression names,
    and from nothing else the version holds: not another component type, not the network's
    custom constraints, not its derived values, and not its timesteps. A write that changes
    none of those types keeps the parent's answer whole
    (``tz_ps_expressions.find_figure_inputs``), so a figure that read anything else would
    serve a number no later edit moves again. A framework that cannot keep this overrides
    ``Framework.list_network_problems``, which ``has_whole_network_rules`` reads: that
    refuses every figure of the framework, and it also sends every edit batch of that
    framework through a read of the whole network."""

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

    def __post_init__(self) -> None:
        if self.group_by is not None and self.aggregate is not Aggregate.SUM:
            # The stored rows, the row cap's total and the answer over no rows are all
            # written as sums; another reduction would store a wrong number under them.
            raise UndeclarableFigureError(
                f"figure {self.name!r} groups by {self.group_by!r} under "
                f"{self.aggregate}, and a grouped figure reduces each group by "
                f"{Aggregate.SUM}"
            )
        if self.group_by is None and self.aggregate is not None:
            raise UndeclarableFigureError(
                f"figure {self.name!r} names no key to group by, so it takes no aggregate"
            )

    @property
    def is_grouped(self) -> bool:
        return self.group_by is not None

    def hash_definition(self) -> str:
        """A digest of everything the stored value depends on: the expression, whether the
        figure reads a solve's results, and for a grouped figure the key and the
        reduction. A stored figure under another digest reads as absent, so a change to
        any of them is worked out again rather than serving the old number. ``unit`` is
        left out: it never changes a value."""
        grouped = "" if self.group_by is None else f"{self.group_by}\x00{self.aggregate}"
        definition = f"{self.expression}\x00{self.is_result_figure}\x00{grouped}"
        return hashlib.sha256(definition.encode()).hexdigest()
