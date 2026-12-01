from __future__ import annotations

import hashlib
from dataclasses import dataclass

from tz_ps_models.expressions import Quantity, Selection
from tz_ps_models.grouped_values import Aggregate

from tz_ps_expressions._parser import parse_derived_value
from tz_ps_expressions._tree import iterate_references
from tz_ps_expressions.measures import (
    MEGAWATT,
    MEGAWATT_HOUR,
    PER_UNIT,
    PYPSA,
    TONNE,
    list_provided,
)

MAX_FIGURE_ROWS = 64
"""A grouped figure's rows go in the version's metadata. Every network read answers that
document, so the row count must be bounded."""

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
    """A scalar figure's expression reduces its own cells. A grouped figure's must not. A
    reduction removes the component axis, and the query needs that axis to group the
    values, so ``aggregate`` reduces each group instead."""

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
    """How a grouped figure reduces each group. None for a scalar figure."""

    @property
    def is_grouped(self) -> bool:
        return self.group_by is not None

    def hash_expression(self) -> str:
        return hashlib.sha256(self.expression.encode()).hexdigest()

    def list_component_types(self) -> list[str]:
        """Each component type the expression names, as its framework spells it. A network
        that holds none of them has no value for the figure, and a client that knows the
        counts draws no tile for it rather than showing a refusal."""
        return sorted(
            {
                reference.component_type
                for reference in iterate_references(parse_derived_value(self.expression))
                if isinstance(reference, Quantity | Selection)
            }
        )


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
