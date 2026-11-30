"""The headline figures the app shows as one number, each declared once."""

from __future__ import annotations

import hashlib
from dataclasses import dataclass

from tz_ps_models.grouped_values import Aggregate

from tz_ps_expressions.measures import (
    MEGAWATT,
    MEGAWATT_HOUR,
    PER_UNIT,
    PYPSA,
    TONNE,
    list_provided,
)

MAX_FIGURE_ROWS = 64
"""A grouped figure's rows go in the version's metadata, which every network read answers,
so a network with more key values keeps the largest rows and sums the rest into one."""

_CARRIER = "carrier"

_EMISSIONS = (
    "where(Generator.efficiency > 0, "
    "supply(Generator) / Generator.efficiency * Generator.carrier.co2_emissions)"
)


@dataclass(frozen=True)
class Figure:
    name: str
    """Names the stored value and reaches a client, so it is a contract: a change to it
    makes every stored figure of the old name unreadable."""

    expression: str
    """A scalar figure's expression reduces its own cells. A grouped figure's must not:
    a reduction drops the component axis, so there is nothing left to group by, and
    ``aggregate`` is what reduces each group instead."""

    unit: str
    """The unit the expression's own answer is in. A value is never converted; a client
    scales it for display, as it shows ``PER_UNIT`` as a percentage."""

    frameworks: frozenset[str]
    """Each framework's name lowercased, as the framework registry keys it."""

    is_result_figure: bool
    """Whether working it out reads what only a successful solve gives. False for an input
    figure, which the write of any version can work out."""

    group_by: str | None = None
    aggregate: Aggregate | None = None
    """How a grouped figure reduces each group. None for a scalar figure, whose expression
    reduces its own cells."""

    @property
    def is_grouped(self) -> bool:
        return self.group_by is not None

    def hash_expression(self) -> str:
        return hashlib.sha256(self.expression.encode()).hexdigest()


FIGURES = (
    Figure(
        name="co2_emissions",
        expression=f"sum({_EMISSIONS})",
        unit=TONNE,
        frameworks=frozenset({PYPSA}),
        is_result_figure=True,
    ),
    Figure(
        name="curtailment",
        expression="sum(curtailment(Generator))",
        unit=MEGAWATT_HOUR,
        frameworks=frozenset({PYPSA}),
        is_result_figure=True,
    ),
    Figure(
        name="peak_line_loading",
        expression="max(where(Line.s_nom_opt > 0, abs(Line.p0) / Line.s_nom_opt))",
        unit=PER_UNIT,
        frameworks=frozenset({PYPSA}),
        is_result_figure=True,
    ),
    Figure(
        name="installed_generator_capacity_by_carrier",
        expression="Generator.p_nom",
        unit=MEGAWATT,
        frameworks=frozenset({PYPSA}),
        is_result_figure=False,
        group_by=_CARRIER,
        aggregate=Aggregate.SUM,
    ),
    Figure(
        name="installed_storage_capacity_by_carrier",
        expression="StorageUnit.p_nom",
        unit=MEGAWATT,
        frameworks=frozenset({PYPSA}),
        is_result_figure=False,
        group_by=_CARRIER,
        aggregate=Aggregate.SUM,
    ),
)


def find_figure(name: str) -> Figure | None:
    return next((figure for figure in FIGURES if figure.name == name), None)


def list_framework_figures(framework: str) -> list[Figure]:
    return list_provided(FIGURES, framework)


__all__ = [
    "FIGURES",
    "MAX_FIGURE_ROWS",
    "Figure",
    "find_figure",
    "list_framework_figures",
]
