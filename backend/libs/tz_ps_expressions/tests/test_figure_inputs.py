"""What `find_figure_inputs` bounds, and what it refuses.

A figure it bounds wrongly serves a wrong number for ever, where one it refuses is worked
out again, so every shape it cannot follow is refused here (#3196).
"""

from __future__ import annotations

from dataclasses import replace

import pytest
from tz_ps_expressions import ChangedInputs, find_figure_inputs
from tz_ps_models import Aggregate, Figure
from tz_ps_pypsa import PyPSAFramework

CAPACITY_BY_CARRIER = Figure(
    name="capacity_by_carrier",
    expression="Generator.p_nom",
    unit="MW",
    is_result_figure=False,
    group_by="carrier",
    aggregate=Aggregate.SUM,
)


def _build_figure(expression: str, *, is_result_figure: bool = False) -> Figure:
    return Figure(name="held", expression=expression, unit="MW", is_result_figure=is_result_figure)


def test_a_figure_reads_the_type_its_expression_names() -> None:
    # Act
    found = find_figure_inputs(CAPACITY_BY_CARRIER, "pypsa")

    # Assert
    assert found is not None
    assert found.component_types == frozenset({"generator"})


def test_arithmetic_over_two_types_reads_both() -> None:
    # Act
    found = find_figure_inputs(_build_figure("Generator.p_nom * 2 - Line.s_nom"), "pypsa")

    # Assert
    assert found is not None
    assert found.component_types == frozenset({"generator", "line"})


def test_a_change_to_another_attribute_of_a_read_type_moves_the_figure() -> None:
    """PyPSA counts the components whose `active` is not False, so an attribute the
    expression never names decides the figure's value."""
    # Arrange
    found = find_figure_inputs(CAPACITY_BY_CARRIER, "pypsa")
    assert found is not None

    # Act, Assert
    assert found.is_moved_by(ChangedInputs({"Generator"}))


def test_a_type_spelled_in_another_case_moves_the_figure() -> None:
    """A network answers a component under any casing of its type, so a document that
    spells one another way is read by the figure all the same."""
    # Arrange
    found = find_figure_inputs(CAPACITY_BY_CARRIER, "pypsa")
    assert found is not None

    # Act, Assert
    assert found.is_moved_by(ChangedInputs({"generator"}))


def test_a_change_to_a_type_no_figure_reads_moves_nothing() -> None:
    # Arrange
    found = find_figure_inputs(CAPACITY_BY_CARRIER, "pypsa")
    assert found is not None

    # Act, Assert
    assert not found.is_moved_by(ChangedInputs({"Bus"}))


@pytest.mark.parametrize(
    ("expression", "why"),
    [
        ("sum(Generator.p_nom)", "a call reaches a measure, a built-in or a reduction over time"),
        ("Link.bus0.carrier", "a step reads another component"),
        ("Generator[carrier=gas].p_nom", "a filter can match on a type this answer omits"),
        ("Generator.", "the parser refuses the expression"),
        ("Generator.not_an_attribute", "the framework declares no such attribute"),
        ("Generator.efficiency", "the framework may hold the attribute over time"),
        ("Generator.p", "a solve alone reports the attribute"),
    ],
)
def test_an_expression_whose_inputs_no_type_bounds_is_refused(expression: str, why: str) -> None:
    assert find_figure_inputs(_build_figure(expression), "pypsa") is None, why


def test_a_group_key_that_steps_through_a_reference_is_refused() -> None:
    """The key then reads a type of its own, which this answer does not name."""
    # Arrange
    grouped_by_a_step = replace(CAPACITY_BY_CARRIER, group_by="bus.carrier")

    # Act, Assert
    assert find_figure_inputs(grouped_by_a_step, "pypsa") is None


def test_a_result_figure_is_refused() -> None:
    assert (
        find_figure_inputs(_build_figure("Generator.p_nom", is_result_figure=True), "pypsa") is None
    )


def test_a_framework_with_whole_network_rules_is_refused(monkeypatch: pytest.MonkeyPatch) -> None:
    """Its own rules read whatever components they like, so a figure can follow a component
    its expression names nowhere."""
    # Arrange
    monkeypatch.setattr(PyPSAFramework, "has_whole_network_rules", property(lambda _: True))

    # Act, Assert
    assert find_figure_inputs(CAPACITY_BY_CARRIER, "pypsa") is None


def test_a_framework_nothing_registers_is_refused() -> None:
    assert find_figure_inputs(CAPACITY_BY_CARRIER, "not_a_framework") is None
