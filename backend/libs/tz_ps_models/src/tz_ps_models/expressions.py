"""The vocabulary a framework and the expression grammar share: one reference as it is
written, what a framework says about an attribute, and what a check or a calculation reads
of a framework and one network.

A framework package implements the lookups here and reads these fields. It never parses an
expression text, nor walks a parsed one: ``tz_ps_expressions`` does both, and hands each
reference to the framework one at a time.
"""

from __future__ import annotations

from dataclasses import dataclass, field
from enum import StrEnum
from typing import Protocol

import numpy as np
import numpy.typing as npt

FloatGrid = npt.NDArray[np.float64]
HeldGrid = npt.NDArray[np.bool_]


class ProblemSeverity(StrEnum):
    ERROR = "error"
    WARNING = "warning"


@dataclass(frozen=True)
class ExpressionProblem:
    """A problem in one expression, at the text it marks. ``ConstraintProblem`` is this
    with the index and the name of the expression that holds it."""

    message: str
    position: int
    end: int
    severity: ProblemSeverity = ProblemSeverity.ERROR


class Period(StrEnum):
    """A calendar period a reduction works over, one row for each."""

    DAY = "day"
    MONTH = "month"


@dataclass(frozen=True)
class TimeAxis:
    labels: tuple[str, ...]
    weightings: tuple[float, ...]
    """What a sum over time multiplies each timestep's value by."""


class FilterOperator(StrEnum):
    EQUAL = "="
    NOT_EQUAL = "!="
    IN = "in"
    NOT_IN = "not in"
    LIKE = "like"
    LESS = "<"
    LESS_EQUAL = "<="
    GREATER = ">"
    GREATER_EQUAL = ">="


@dataclass(frozen=True)
class Filter:
    """``key = value`` and the other single-value operators hold one value; ``key in (…)``
    and ``key not in (…)`` hold each, in the order written. ``step`` is the attribute read
    on the component ``key`` names, as in ``bus.carrier``. The name shorthand,
    ``Type["a"]`` or ``Type["a", "b"]``, is a ``name`` filter with ``=`` or ``in``.
    ``position`` is where the key starts."""

    key: str
    values: tuple[str, ...]
    position: int
    operator: FilterOperator = FilterOperator.EQUAL
    step: str | None = None
    end: int = field(kw_only=True)


@dataclass(frozen=True)
class Quantity:
    """``component_type[filters].attribute``, or ``component_type[filters].step.attribute``
    one step through a reference. The names are opaque here: the framework decides what
    each, and each filter key, means. ``position`` is where the reference starts and
    ``end`` is where that ends; each other position is where its name starts."""

    component_type: str
    filters: tuple[Filter, ...]
    attribute: str
    position: int
    component_type_position: int
    attribute_position: int
    step: str | None = None
    step_position: int | None = None
    end: int = field(kw_only=True)

    @property
    def name(self) -> str:
        steps = (self.component_type, self.step, self.attribute)
        return ".".join(step for step in steps if step is not None)

    @property
    def component_type_end(self) -> int:
        return self.component_type_position + len(self.component_type)

    @property
    def attribute_end(self) -> int:
        return self.attribute_position + len(self.attribute)

    @property
    def step_end(self) -> int | None:
        if self.step is None or self.step_position is None:
            return None
        return self.step_position + len(self.step)


@dataclass(frozen=True)
class Selection:
    """``component_type[filters]`` with no attribute, which only a measure takes."""

    component_type: str
    filters: tuple[Filter, ...]
    position: int
    end: int = field(kw_only=True)

    @property
    def component_type_end(self) -> int:
        return self.position + len(self.component_type)


Reference = Quantity | Selection
"""One ``Type[filters].attribute``, or one ``Type[filters]``, as the text writes it."""


class AttributeKind(StrEnum):
    """How an expression reads an attribute.

    ``INPUT``: a value known before the solve, a number or text such as ``carrier``, and a
    number may multiply a variable in a constraint. ``VARIABLE``: a decision variable, or a
    value the solve sets as a linear function of one, and in a constraint stands for it;
    after the solve it is the solved value, even where a component fixes it. ``RESULT``:
    only reported by the solve, so a constraint refuses it.
    """

    INPUT = "input"
    VARIABLE = "variable"
    RESULT = "result"


@dataclass(frozen=True)
class AttributeFacts:
    kind: AttributeKind
    is_over_time: bool
    references: str | None = None
    """The one component type the attribute's value names, which a step follows."""
    is_money: bool = False
    """Weighted over time as money is, as a price is, rather than as energy."""
    solved_name: str | None = None
    """The result that holds a variable's solved value, where the variable does not hold
    it itself. The type must declare it, with the variable's own ``is_over_time``, which
    the check and the cell limit read. A solved version takes ``is_money`` from the
    result."""
    paired_input: str | None = None
    """The input a result belongs beside. Where that is a variable, a constraint that
    names the result is told to write the variable."""


@dataclass(frozen=True)
class MatchCount:
    """How many of the components one quantity matches the solve takes as decision
    variables, and how many as fixed numbers."""

    variables: int
    constants: int


@dataclass(frozen=True)
class Weighting:
    name: str | None
    values: FloatGrid
    is_money: bool = False
    """The name cannot say it: a framework may name no weighting for money."""


@dataclass(frozen=True)
class Cells:
    """``values`` and ``is_held`` are two-dimensional: a row per component, or one row
    where there is no component dimension, and a column per timestep, or one column where
    there is no time dimension."""

    values: FloatGrid
    is_held: HeldGrid
    """False where a cell holds no value."""
    components: tuple[str, ...] | None
    """The name of each row, or None where there is no component dimension."""
    component_types: tuple[str, ...] = ()
    """The type of each row's component, where there is a component dimension."""
    has_time: bool = False
    hours: int | None = None
    """How many times each value counts the hours its timestep stands for: 1 for an energy,
    such as a measure, and 0 for a power, such as an output attribute. None where there is
    no time dimension."""
    weighting: Weighting | None = None
    """What a sum over time multiplies a value of ``hours`` 0 by, and what a mean or a count
    over time counts. None where there is no time dimension."""
    once: FloatGrid | None = None
    """The part of each value of ``hours`` 1 that is not multiplied by ``weighting``, which a
    mean over time divides by the number of timesteps, not by the weighting. None where
    there is none."""

    def calculate_totals(self) -> list[float | None]:
        """Each row's sum over time, as ``sum`` adds it up, or its one cell where there is no
        time dimension. None for a row that holds no cell, or whose ``hours`` a sum over time
        refuses."""
        scale = self.build_sum_scale()
        totals: list[float | None] = []
        for values, is_held in zip(self.values, self.is_held, strict=True):
            if scale is None or not is_held.any():
                totals.append(None)
                continue
            with np.errstate(all="ignore"):
                totals.append(float(np.sum((values * scale)[is_held])))
        return totals

    def build_weights(self) -> FloatGrid:
        return np.ones(self.values.shape[1]) if self.weighting is None else self.weighting.values

    def build_sum_scale(self) -> FloatGrid | None:
        """What a sum over time multiplies each timestep's value by: the weighting for a
        power, 1 for an energy, and None for a value that is neither."""
        if not self.has_time:
            return np.ones(self.values.shape[1])
        match self.hours:
            case 0:
                return self.build_weights()
            case 1 | None:
                return np.ones(self.values.shape[1])
        return None


class ExpressionLookup(Protocol):
    """What the shape check and a calculation read of a framework and of one network."""

    def find_attribute(self, component_type: str, attribute: str) -> AttributeFacts | None: ...

    def has_network(self) -> bool:
        """False where no network is at hand, which skips the alignment check."""
        ...

    def list_matches(self, reference: Reference) -> list[str]:
        """The sorted names of the components ``reference``'s selection admits."""
        ...


class ReferenceRules(Protocol):
    """What a framework alone can say about one reference. The shared check gives it each
    reference of an expression in the order written, and never the text."""

    def list_reference_problems(self, reference: Reference) -> list[ExpressionProblem]:
        """What the framework's catalogue refuses in this type, attribute or filter key.
        The lookup must answer this with no network, and may also read a network it
        holds."""
        ...

    def list_matched_reference_problems(self, reference: Reference) -> list[ExpressionProblem]:
        """What the network shows about this reference, such as a selection matching
        nothing. Called only while ``has_network`` is True."""
        ...


class ConstraintLookup(ExpressionLookup, ReferenceRules, Protocol):
    """What a custom constraint's check reads of a framework and of one network."""

    def calculate_match_count(self, quantity: Quantity) -> MatchCount: ...

    def find_time_axis(self) -> TimeAxis | None:
        """None where no network is at hand."""
        ...


class ValueLookup(ExpressionLookup, ReferenceRules, Protocol):
    """What a derived value's check and calculation read of a framework and of one
    network."""

    def read_value(self, component_type: str, name: str, attribute: str) -> object:
        """The value the component holds in its document, or the framework's default where
        it holds none; None where there is neither, or no such component. A series held
        apart from the document is not read here."""
        ...
