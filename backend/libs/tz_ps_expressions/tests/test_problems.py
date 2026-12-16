"""The shared check over a stub lookup: which stage answers, and in which order."""

from __future__ import annotations

from collections.abc import Iterator
from dataclasses import dataclass, field

import pytest
from tz_ps_expressions import (
    list_constraint_problems,
    list_derived_value_problems,
    list_quantity_match_counts,
)
from tz_ps_models import CustomConstraint, DerivedValue, Measure
from tz_ps_models.expressions import (
    AttributeFacts,
    AttributeKind,
    ExpressionProblem,
    MatchCount,
    ProblemSeverity,
    Quantity,
    Reference,
    TimeAxis,
)
from tz_ps_models.framework import ComponentModelFramework

_KINDS = {
    "p_nom": AttributeKind.VARIABLE,
    "p": AttributeKind.VARIABLE,
    "carrier": AttributeKind.INPUT,
}


@dataclass
class _Lookup:
    """A framework that knows one type, three attributes and one component."""

    network: bool = True
    refused: str = ""
    """The attribute its catalogue refuses."""
    seen: list[str] = field(default_factory=list)
    axis: TimeAxis | None = None

    def find_attribute(self, component_type: str, attribute: str) -> AttributeFacts | None:
        kind = _KINDS.get(attribute)
        if component_type != "Generator" or kind is None:
            return None
        return AttributeFacts(kind, attribute == "p")

    def has_network(self) -> bool:
        return self.network

    def list_matches(self, reference: Reference) -> list[str]:
        return ["gas"]

    def list_reference_problems(self, reference: Reference) -> list[ExpressionProblem]:
        self.seen.append("catalogue")
        if isinstance(reference, Quantity) and reference.attribute == self.refused:
            return [ExpressionProblem("the catalogue refuses it", 0, 1)]
        return []

    def list_matched_reference_problems(self, reference: Reference) -> list[ExpressionProblem]:
        self.seen.append("network")
        return [ExpressionProblem("it matches nothing", 0, 1, ProblemSeverity.WARNING)]

    def calculate_match_count(self, quantity: Quantity) -> MatchCount:
        return MatchCount(2, 3)

    def read_value(self, component_type: str, name: str, attribute: str) -> object:
        return 1.0

    def find_time_axis(self) -> TimeAxis | None:
        self.seen.append("axis")
        return self.axis


class _HeatFramework(ComponentModelFramework):
    @property
    def measures(self) -> tuple[Measure, ...]:
        return (
            Measure(name="heat_output", description="Heat put out.", unit="MWh", is_over_time=True),
        )


_FRAMEWORK = ComponentModelFramework("temoa")


def _build_constraint(expression: str) -> list[CustomConstraint]:
    return [CustomConstraint(name="cap", expression=expression)]


def test_a_syntax_refusal_is_the_only_problem_of_that_constraint() -> None:
    # Act
    problems = list_constraint_problems(
        _build_constraint("sum(Generator.p_nom"), _Lookup(), _FRAMEWORK
    )

    # Assert
    assert [(problem.index, problem.name) for problem in problems] == [(0, "cap")]
    assert "Expected" in problems[0].message


def test_the_catalogue_answers_before_the_shape() -> None:
    # Arrange
    lookup = _Lookup(refused="p_nom")

    # Act
    problems = list_constraint_problems(
        _build_constraint("Generator.p_nom * Generator.p <= 1"), lookup, _FRAMEWORK
    )

    # Assert
    assert [problem.message for problem in problems] == ["the catalogue refuses it"]
    assert "network" not in lookup.seen


def test_a_shape_refusal_leaves_out_what_the_network_shows() -> None:
    # Arrange
    lookup = _Lookup()

    # Act
    problems = list_constraint_problems(
        _build_constraint("Generator.p_nom * Generator.p <= 1"), lookup, _FRAMEWORK
    )

    # Assert
    assert [problem.message for problem in problems] == [
        "Two variables can't be multiplied: a constraint must be linear, so a variable "
        "can only be multiplied by an input or a number."
    ]
    assert "network" not in lookup.seen


def test_the_network_answers_last_and_its_findings_carry_the_name() -> None:
    # Act
    problems = list_constraint_problems(
        _build_constraint("sum(Generator.p_nom) <= 1"), _Lookup(), _FRAMEWORK
    )

    # Assert
    assert [(problem.name, problem.message, problem.severity) for problem in problems] == [
        ("cap", "it matches nothing", ProblemSeverity.WARNING)
    ]


def test_a_lookup_with_no_network_asks_it_nothing() -> None:
    # Arrange
    lookup = _Lookup(network=False)

    # Act
    problems = list_constraint_problems(
        _build_constraint("sum(Generator.p_nom) <= 1"), lookup, _FRAMEWORK
    )

    # Assert
    assert problems == []
    assert "network" not in lookup.seen


def test_a_measure_its_framework_declares_is_refused_in_a_constraint_as_a_result() -> None:
    # Act
    problems = list_constraint_problems(
        _build_constraint("sum(heat_output(Generator)) <= 1"), _Lookup(), _HeatFramework("heat")
    )

    # Assert
    assert [problem.message for problem in problems] == [
        "`heat_output` is a result, which a constraint can't use."
    ]


def test_a_call_its_framework_does_not_declare_is_refused_in_a_constraint_naming_it() -> None:
    # Act
    problems = list_constraint_problems(
        _build_constraint("sum(heat_output(Generator)) <= 1"), _Lookup(), _FRAMEWORK
    )

    # Assert
    assert [problem.message for problem in problems] == [
        "`heat_output` is not a function or a measure of a temoa network."
    ]


def test_the_framework_name_in_a_refusal_is_written_as_it_is_spelt() -> None:
    # Act
    problems = list_constraint_problems(
        _build_constraint("sum(heat_output(Generator)) <= 1"),
        _Lookup(),
        ComponentModelFramework("Heat $& Power"),
    )

    # Assert
    assert [problem.message for problem in problems] == [
        "`heat_output` is not a function or a measure of a Heat $& Power network."
    ]


@pytest.mark.usefixtures("registered_frameworks")
def test_a_derived_value_reads_the_measures_of_its_framework() -> None:
    # Act
    problems = list_derived_value_problems(
        [DerivedValue(name="built", expression="sum(supply(Generator))")],
        _Lookup(),
        ComponentModelFramework("osemosys"),
    )

    # Assert
    assert [problem.name for problem in problems] == ["built"]
    assert "osemosys" in problems[0].message


def test_a_match_count_comes_from_the_lookup_for_each_quantity() -> None:
    # Act
    counts = list_quantity_match_counts(
        _build_constraint("sum(Generator.p_nom) + sum(Generator.p) <= 1"), _Lookup(), _FRAMEWORK
    )

    # Assert
    assert [(count.quantity, count.variables, count.constants) for count in counts] == [
        ("Generator.p_nom", 2, 3),
        ("Generator.p", 2, 3),
    ]


def test_a_constraint_with_an_error_is_counted_not_at_all() -> None:
    # Act
    counts = list_quantity_match_counts(
        _build_constraint("Generator.p_nom * Generator.p <= 1"), _Lookup(), _FRAMEWORK
    )

    # Assert
    assert counts == []


def test_a_constraint_with_no_window_reads_no_time_axis() -> None:
    # Arrange
    lookup = _Lookup(axis=TimeAxis(("t0",), (1.0,)))

    # Act
    list_constraint_problems(_build_constraint("sum(Generator.p) <= 1"), lookup, _FRAMEWORK)

    # Assert
    assert "axis" not in lookup.seen


def test_a_rolling_window_is_held_to_the_count_of_timesteps_the_lookup_gives() -> None:
    # Arrange
    lookup = _Lookup(axis=TimeAxis(("t0", "t1"), (1.0, 1.0)))

    # Act
    problems = list_constraint_problems(
        _build_constraint("sum(Generator.p, over=rolling(3)) <= 1"), lookup, _FRAMEWORK
    )

    # Assert
    assert [
        (problem.message, problem.position, problem.end, problem.severity) for problem in problems
    ] == [
        (
            "`over=rolling(3)` needs 3 timesteps, and the network has 2.",
            22,
            32,
            ProblemSeverity.ERROR,
        ),
        ("it matches nothing", 0, 1, ProblemSeverity.WARNING),
    ]


class _CountedLabels(tuple[str, ...]):
    def __iter__(self) -> Iterator[str]:
        raise AssertionError("the labels were read")


def test_a_rolling_window_the_timesteps_hold_reads_no_label() -> None:
    # Arrange
    lookup = _Lookup(axis=TimeAxis(_CountedLabels(("t0", "t1", "t2")), (1.0, 1.0, 1.0)))

    # Act
    problems = list_constraint_problems(
        _build_constraint("sum(Generator.p, over=rolling(3)) <= 1"), lookup, _FRAMEWORK
    )

    # Assert
    assert [problem.severity for problem in problems] == [ProblemSeverity.WARNING]


def test_a_rolling_window_with_no_network_at_hand_is_held_to_no_count() -> None:
    # Act
    problems = list_constraint_problems(
        _build_constraint("sum(Generator.p, over=rolling(3)) <= 1"), _Lookup(), _FRAMEWORK
    )

    # Assert
    assert [problem.severity for problem in problems] == [ProblemSeverity.WARNING]


def test_the_first_rolling_window_too_large_is_the_one_marked() -> None:
    # Arrange
    lookup = _Lookup(axis=TimeAxis(("t0", "t1"), (1.0, 1.0)))
    expression = "sum(Generator.p, over=rolling(3)) <= 2 * sum(Generator.p, over=rolling(3))"

    # Act
    problems = list_constraint_problems(_build_constraint(expression), lookup, _FRAMEWORK)

    # Assert
    errors = [problem for problem in problems if problem.severity is ProblemSeverity.ERROR]
    assert [(problem.position, problem.end) for problem in errors] == [(22, 32)]
