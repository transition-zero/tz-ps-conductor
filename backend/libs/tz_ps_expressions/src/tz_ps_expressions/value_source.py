"""What a calculation reads of one solved version, and the two names a read resolves
through."""

from __future__ import annotations

from collections.abc import Sequence
from typing import Protocol

from tz_ps_models import Framework, Measure
from tz_ps_models.expressions import (
    AttributeFacts,
    AttributeKind,
    Cells,
    ExpressionLookup,
    FloatGrid,
    HeldGrid,
    Quantity,
    Selection,
)

SOLVED_SUFFIX = "_opt"

OBJECTIVE_WEIGHTING = "objective"

PRICE = ("Bus", "marginal_price")
"""A bus's price, like money, is averaged over time by the objective weighting, and every
other value by the weighting that counts energy."""


class ValueSource(ExpressionLookup, Protocol):
    """What the calculation reads of one solved version."""

    @property
    def framework(self) -> Framework:
        """The framework the version names, which declares the measures and built-ins its
        expressions may call."""
        ...

    @property
    def objective(self) -> float | None:
        """The solve's whole objective, any constant the framework holds apart included;
        None where the version holds none."""
        ...

    @property
    def energy_weighting_name(self) -> str | None:
        """The snapshot weighting the framework counts energy by, or None where it names
        none."""
        ...

    def build_snapshot_weighting(self, name: str | None) -> FloatGrid:
        """The named snapshot weighting at each timestep, 1 at every timestep for None or
        a name the framework does not declare."""
        ...

    def read_values(
        self,
        component_type: str,
        attribute: str,
        names: Sequence[str | None],
        is_over_time: bool,
    ) -> tuple[FloatGrid, HeldGrid]:
        """A row per name, in order, with a column per timestep where ``is_over_time``, or
        one column. A None name, or a component holding no number there, is not held."""
        ...

    def read_references(
        self, component_type: str, attribute: str, names: Sequence[str]
    ) -> list[str | None]:
        """The component each of ``names`` names in ``attribute``, or None."""
        ...

    def read_measure(self, measure: Measure, selection: Selection | None) -> Cells:
        """A row per component the selection admits, in ``list_matches`` order, or per
        component that holds the measure where there is no selection."""
        ...


def find_attribute_facts(reference: Quantity, source: ValueSource) -> AttributeFacts | None:
    """What the source knows of the attribute a quantity names, through the component its
    ``step`` names where it has one."""
    if reference.step is None:
        return source.find_attribute(reference.component_type, reference.attribute)
    stepped = source.find_attribute(reference.component_type, reference.step)
    if stepped is None or stepped.references is None:
        return None
    return source.find_attribute(stepped.references, reference.attribute)


def find_solved_attribute(source: ValueSource, component_type: str, attribute: str) -> str:
    """A variable's solved value is the result named ``<variable>_opt`` where the type
    declares one, as a capacity's is, and the variable itself otherwise."""
    facts = source.find_attribute(component_type, attribute)
    if facts is None or facts.kind is not AttributeKind.VARIABLE:
        return attribute
    solved = source.find_attribute(component_type, attribute + SOLVED_SUFFIX)
    if solved is None or solved.kind is not AttributeKind.RESULT:
        return attribute
    return attribute + SOLVED_SUFFIX
