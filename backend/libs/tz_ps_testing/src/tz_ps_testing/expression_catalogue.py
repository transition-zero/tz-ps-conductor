"""One list of formula texts for the correctness suite and the benchmark, and the
inventory of the expression language they must cover.

The inventory is derived from the libraries that define the language, never hand-kept, so
a newly supported atom becomes a required case with no second step. Every source is a
closed set: four ``StrEnum``s, the function table, and a framework's own measures,
built-ins and parameter types.
"""

from __future__ import annotations

from collections.abc import Callable, Mapping, Sequence
from dataclasses import dataclass, field, fields
from enum import StrEnum

from tz_ps_expressions import Comparator, LogicalOperator, Operator, list_functions
from tz_ps_models import (
    Aggregate,
    FilterOperator,
    Framework,
    OverTime,
    TimeWindow,
    ValueQuery,
)

NEGATION = "negation"
"""The leading minus, which ``Operator`` does not name: the parser builds a ``Negation``."""

LOGICAL_NOT = "not"
"""``not``, which ``LogicalOperator`` does not name: the parser builds a ``LogicalNot``."""

NUMBER = "number"

REFERENCE_STEP = "reference_step"

ANY = "any"
"""The one measure or built-in entry a correctness case covers, where the benchmark
inventory names each measure and each built-in of its own."""


class InventoryGroup(StrEnum):
    FUNCTION = "function"
    ARITHMETIC = "arithmetic"
    COMPARISON = "comparison"
    LOGICAL = "logical"
    FILTER = "filter"
    LEAF = "leaf"
    MEASURE = "measure"
    BUILT_IN = "built_in"


@dataclass(frozen=True, order=True)
class InventoryEntry:
    group: InventoryGroup
    name: str

    def __str__(self) -> str:
        return f"{self.group.value}:{self.name}"


class Fixture(StrEnum):
    SMALL_INPUTS = "small_inputs"
    SMALL_SOLVED = "small_solved"


@dataclass(frozen=True)
class Request:
    """The value query a case sends, less the formula."""

    group_by: tuple[str, ...] = ()
    aggregate: Aggregate = Aggregate.SUM
    over_time: OverTime | None = None
    offset: int = 0
    limit: int | None = None
    bucket_starts: tuple[int, ...] | None = None

    def build_workload_key(self) -> str:
        """Every field of the request, so the benchmark can tell a case that reads more
        than it did from a case that reads the same and got slower. A field added here
        joins the key and makes every reference read as no reference until the thirty-night
        window rolls, which is the cheaper fault: the other one stops a release."""
        return ";".join(f"{held.name}={getattr(self, held.name)}" for held in fields(self))

    def build_body(self, expression: str) -> dict[str, object]:
        time: dict[str, object] = {}
        if self.offset:
            time["offset"] = self.offset
        if self.limit is not None:
            time["limit"] = self.limit
        if self.bucket_starts is not None:
            time["bucket_starts"] = list(self.bucket_starts)
        body: dict[str, object] = {"expression": expression, "aggregate": self.aggregate}
        if self.group_by:
            body["group_by"] = list(self.group_by)
        if self.over_time is not None:
            body["over_time"] = self.over_time
        if time:
            body["time"] = time
        return body

    def build_query(self, expression: str) -> ValueQuery:
        """For a caller that reads the query in process rather than over HTTP."""
        return ValueQuery(
            expression=expression,
            group_by=self.group_by,
            aggregate=self.aggregate,
            over_time=self.over_time,
            time=TimeWindow(offset=self.offset, limit=self.limit, bucket_starts=self.bucket_starts),
        )


CellReference = Callable[[str, int], float | None]
"""The value of one cell: the component's name and the timestep's index, from the
fixture's declared numbers. None where the cell holds no value."""


@dataclass(frozen=True)
class Reference:
    """How to calculate a case's expected answer without the planner or the engine."""

    cell: CellReference
    components: tuple[str, ...]
    """The rows the formula reads, in the fixture's order."""
    hours: int | None = 0
    """How many times the value counts the hours each timestep stands for, as production's
    ``Cells.hours`` does: 0 for a power, 1 for an energy, None with no time axis."""
    reduction: str | None = None
    """The reduction the formula states itself, or None where the request reduces it."""


@dataclass(frozen=True)
class ExpressionCase:
    """One formula, its request and the inventory entries it covers.

    A case carrying a ``reference`` is a correctness case as well as a benchmark case.
    """

    case_id: str
    expression: str
    covers: tuple[InventoryEntry, ...]
    fixture: Fixture = Fixture.SMALL_INPUTS
    request: Request = field(default_factory=Request)
    reference: Reference | None = None


def build_function(name: str) -> InventoryEntry:
    return InventoryEntry(InventoryGroup.FUNCTION, name)


def build_arithmetic(name: str) -> InventoryEntry:
    return InventoryEntry(InventoryGroup.ARITHMETIC, name)


def build_comparison(name: str) -> InventoryEntry:
    return InventoryEntry(InventoryGroup.COMPARISON, name)


def build_logical(name: str) -> InventoryEntry:
    return InventoryEntry(InventoryGroup.LOGICAL, name)


def build_filter(name: str) -> InventoryEntry:
    return InventoryEntry(InventoryGroup.FILTER, name)


def build_leaf(name: str) -> InventoryEntry:
    return InventoryEntry(InventoryGroup.LEAF, name)


def build_leaf_kind(kind: str, series_support: str) -> InventoryEntry:
    return build_leaf(f"{kind}/{series_support}")


def list_inventory(framework: Framework, *, measures_apart: bool) -> frozenset[InventoryEntry]:
    """Every atom and combination type the language supports on ``framework``.

    ``measures_apart`` names each measure and each built-in of its own, which the
    benchmark inventory does and the correctness inventory does not.
    """
    return frozenset(
        [
            *(build_function(name) for name in list_functions()),
            *(build_arithmetic(operator.value) for operator in Operator),
            build_arithmetic(NEGATION),
            *(build_comparison(comparator.value) for comparator in Comparator),
            *(build_logical(operator.value) for operator in LogicalOperator),
            build_logical(LOGICAL_NOT),
            *(build_filter(operator.value) for operator in FilterOperator),
            build_leaf(NUMBER),
            build_leaf(REFERENCE_STEP),
            *_list_leaf_kinds(framework),
            *_list_measure_entries(framework, measures_apart=measures_apart),
        ]
    )


def _list_leaf_kinds(framework: Framework) -> frozenset[InventoryEntry]:
    """A leaf entry is a kind of leaf, not an attribute: a case covers one by reading any
    attribute of that kind. ``kind`` says whether the solve sets the value and
    ``series_support`` whether it holds one number for each timestep."""
    return frozenset(
        build_leaf_kind(parameter.kind.value, parameter.series_support.value)
        for component_type in framework.component_types
        for parameter in component_type.parameter_types
    )


def _list_measure_entries(
    framework: Framework, *, measures_apart: bool
) -> frozenset[InventoryEntry]:
    if not measures_apart:
        return frozenset(
            {
                InventoryEntry(InventoryGroup.MEASURE, ANY),
                InventoryEntry(InventoryGroup.BUILT_IN, ANY),
            }
        )
    return frozenset(
        [
            *(
                InventoryEntry(InventoryGroup.MEASURE, measure.name)
                for measure in framework.measures
            ),
            *(
                InventoryEntry(InventoryGroup.BUILT_IN, built_in.name)
                for built_in in framework.built_ins
            ),
        ]
    )


EXCLUDED_ENTRIES: Mapping[str, str] = {}
"""Each entry that needs no case, with its reason. Every key must also be in the derived
inventory, so an exclusion for an atom the language dropped fails the gate."""


def list_required_entries(
    framework: Framework, *, measures_apart: bool
) -> frozenset[InventoryEntry]:
    excluded = frozenset(EXCLUDED_ENTRIES)
    return frozenset(
        entry
        for entry in list_inventory(framework, measures_apart=measures_apart)
        if str(entry) not in excluded
    )


def list_stale_exclusions(framework: Framework) -> frozenset[str]:
    """Each key of ``EXCLUDED_ENTRIES`` that the derived inventory does not hold."""
    held = {str(entry) for entry in list_inventory(framework, measures_apart=True)}
    return frozenset(name for name in EXCLUDED_ENTRIES if name not in held)


def list_cases() -> tuple[ExpressionCase, ...]:
    # Imported here, not at the top: `expression_cases` imports this module for the types
    # it declares its cases with, so a top-level import would make the pair circular.
    from tz_ps_testing.expression_cases import CASES

    return CASES


def list_correctness_cases() -> tuple[ExpressionCase, ...]:
    return tuple(case for case in list_cases() if case.reference is not None)


def list_uncovered_entries(
    cases: Sequence[ExpressionCase], required: frozenset[InventoryEntry]
) -> frozenset[InventoryEntry]:
    covered = {entry for case in cases for entry in case.covers}
    return required - covered
