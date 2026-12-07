"""What `find_figure_inputs` bounds, and what it refuses.

A figure it bounds wrongly serves a wrong number for ever, where one it refuses is worked
out again, so every shape it cannot follow is refused here (#3196).
"""

from __future__ import annotations

import pytest
from tz_ps_expressions import find_figure_inputs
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


def test_a_grouped_figure_reads_its_value_and_its_group_key() -> None:
    # Act
    found = find_figure_inputs(CAPACITY_BY_CARRIER, "pypsa")

    # Assert
    assert found is not None
    assert found.attributes == frozenset({("Generator", "p_nom"), ("Generator", "carrier")})


def test_arithmetic_over_two_attributes_reads_both() -> None:
    # Act
    found = find_figure_inputs(
        _build_figure("Generator.p_nom * 2 - Generator.capital_cost"), "pypsa"
    )

    # Assert
    assert found is not None
    assert found.attributes == frozenset({("Generator", "p_nom"), ("Generator", "capital_cost")})


@pytest.mark.parametrize(
    ("expression", "why"),
    [
        ("sum(Generator.p_nom)", "a call reaches a measure, a built-in or a reduction over time"),
        # The Link declares a `carrier` of its own, so a bound that read the written
        # names alone would answer the Link's where this reads the Bus's.
        ("Link.bus0.carrier", "a step reads another component"),
        ("Generator[carrier=gas].p_nom", "a filter matches on an attribute no pair names"),
        ("Generator.not_an_attribute", "the framework declares no such attribute"),
        ("Generator.efficiency", "the framework may hold the attribute over time"),
        ("Generator.p", "a solve alone reports the attribute"),
    ],
)
def test_an_expression_whose_inputs_no_pair_bounds_is_refused(expression: str, why: str) -> None:
    assert find_figure_inputs(_build_figure(expression), "pypsa") is None, why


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
