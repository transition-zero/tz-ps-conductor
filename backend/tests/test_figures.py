from __future__ import annotations

import pytest

# Discovery is off in the test process, so without this import the framework is registered
# only if another test imported it first.
import tz_ps_pypsa  # noqa: F401
from tz_ps_expressions import (
    Figure,
    build_version_values,
    calculate_derived_value,
    iterate_references,
    list_framework_figures,
    parse_derived_value,
)
from tz_ps_expressions.version_values import VersionValues
from tz_ps_models import DerivedValue, ProblemSeverity
from tz_ps_models.expressions import Quantity

from tz_ps_conductor.expression_checks import list_derived_value_problems
from tz_ps_conductor.network import Network


def _list_component_types(expression: str) -> list[str]:
    found = {
        reference.component_type
        for reference in iterate_references(parse_derived_value(expression))
        if isinstance(reference, Quantity)
    }
    return sorted(found)


def _build_values(network: Network, *, hides_results: bool = True) -> VersionValues:
    """What a write would read of this network: its document, and no series or measures."""
    values = build_version_values(
        network.model.serialize_with_series_lengths(),
        lambda selection: {},
        lambda query: pytest.fail("a figure of an unsolved version reads no measure"),
        is_solved=False,
    )
    assert values is not None
    return values.build_without_results() if hides_results else values


def _build_pypsa_network() -> Network:
    network = Network(name="figures", framework="pypsa")
    network.timesteps = ["t0", "t1"]
    network.add_component("Carrier", "gas", co2_emissions=0.2)
    network.add_component("Bus", "b0", v_nom=380)
    network.add_component("Bus", "b1", v_nom=380)
    network.add_component("Generator", "ccgt", bus="b0", carrier="gas", p_nom=100.0, efficiency=0.5)
    network.add_component("Line", "b0-b1", bus0="b0", bus1="b1", s_nom=50.0)
    return network


@pytest.mark.parametrize("figure", list_framework_figures("pypsa"), ids=lambda figure: figure.name)
def test_every_figure_s_expression_names_only_what_pypsa_declares(figure: Figure) -> None:
    # Arrange
    network = _build_pypsa_network()

    # Act
    problems = list_derived_value_problems(
        network.model, [DerivedValue(name=figure.name, expression=figure.expression)]
    )

    # Assert
    errors = [problem.message for problem in problems if problem.severity is ProblemSeverity.ERROR]
    assert errors == []


def test_a_grouped_figure_s_key_is_an_attribute_its_components_hold() -> None:
    network = _build_pypsa_network()
    grouped = [figure for figure in list_framework_figures("pypsa") if figure.is_grouped]

    assert grouped, "no grouped figure is declared, so this checks nothing"
    for figure in grouped:
        assert figure.group_by is not None
        for component_type in _list_component_types(figure.expression):
            declared = network.model.framework.get_component_type(component_type)
            assert declared.find_parameter_type(figure.group_by) is not None, (
                f"{component_type} holds no {figure.group_by!r}"
            )


def test_a_scalar_figure_reduces_to_one_number_through_the_engine_alone() -> None:
    """The write hook needs no grouping code for a scalar figure, only the engine."""
    # Arrange
    network = _build_pypsa_network()
    network.add_component("Generator", "ocgt", bus="b0", carrier="gas", p_nom=40.0)
    values = _build_values(network)

    # Act
    cells = calculate_derived_value(parse_derived_value("sum(Generator.p_nom)"), values, "pypsa")

    # Assert
    assert cells.values.shape == (1, 1)
    assert cells.values[0][0] == 140.0


def test_a_version_with_no_solve_must_hide_its_results_before_a_figure_is_read() -> None:
    """A capacity is a variable: read without hiding, it answers 0 with the cell marked
    held, which is a wrong number rather than a gap."""
    # Arrange
    network = _build_pypsa_network()

    # Act
    showing = calculate_derived_value(
        parse_derived_value("sum(Generator.p_nom)"),
        _build_values(network, hides_results=False),
        "pypsa",
    )
    hiding = calculate_derived_value(
        parse_derived_value("sum(Generator.p_nom)"), _build_values(network), "pypsa"
    )

    # Assert
    assert showing.values[0][0] == 0.0
    assert hiding.values[0][0] == 100.0


def test_a_sum_over_nothing_is_held_so_the_count_comes_from_the_operand() -> None:
    """`sum` marks its answer held whatever it summed, so counting the reduced grid would
    always give 1. Decision 7 of the epic needs the operand's count."""
    # Arrange
    values = _build_values(_build_pypsa_network())

    # Act
    reduced = calculate_derived_value(
        parse_derived_value("sum(StorageUnit.p_nom)"), values, "pypsa"
    )
    operand = calculate_derived_value(parse_derived_value("StorageUnit.p_nom"), values, "pypsa")

    # Assert
    assert reduced.values[0][0] == 0.0
    assert bool(reduced.is_held[0][0]) is True
    assert int(operand.is_held.sum()) == 0
