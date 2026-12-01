from __future__ import annotations

import pytest

# Discovery is off in the test process, so without this import the framework is registered
# only if another test imported it first.
import tz_ps_pypsa  # noqa: F401
from tz_ps_expressions import (
    Figure,
    VersionValues,
    build_version_values,
    calculate_derived_value,
    iterate_references,
    list_framework_figures,
    parse_derived_value,
)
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


def _build_values_showing_results(network: Network) -> VersionValues:
    values = build_version_values(
        network.model.serialize_with_series_lengths(),
        lambda selection: {},
        lambda query: pytest.fail("a figure of an unsolved version reads no measure"),
        is_solved=False,
    )
    assert values is not None
    return values


def _build_values(network: Network) -> VersionValues:
    return _build_values_showing_results(network).build_without_results()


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


@pytest.mark.parametrize(
    ("expression", "expected", "operand_shape"),
    [
        ("sum(Generator.p_nom)", 140.0, (2, 1)),
        ("mean(Generator.p_max_pu * Generator.p_nom)", 70.0, (2, 2)),
    ],
    ids=["no-time-axis", "both-axes"],
)
def test_a_scalar_figure_reduces_every_axis_through_the_engine_alone(
    expression: str, expected: float, operand_shape: tuple[int, int]
) -> None:
    """The second case has two components and two timesteps, so a reduction that left the
    time axis would answer a row of numbers rather than one."""
    # Arrange
    network = _build_pypsa_network()
    network.add_component("Generator", "ocgt", bus="b0", carrier="gas", p_nom=40.0)
    values = _build_values(network)
    inner = parse_derived_value(expression[expression.index("(") + 1 : -1])

    # Act
    cells = calculate_derived_value(parse_derived_value(expression), values, "pypsa")

    # Assert
    assert calculate_derived_value(inner, values, "pypsa").values.shape == operand_shape
    assert cells.values.shape == (1, 1)
    assert cells.values[0][0] == expected
    assert bool(cells.is_held[0][0]) is True


def test_a_version_with_no_solve_must_hide_its_results_before_a_figure_is_read() -> None:
    """A capacity is a variable, so the engine reads ``p_nom_opt`` where the version holds
    a result. Read without the hide step, an unsolved version answers 0 with the cell
    marked held, which is a wrong number and not a gap."""
    # Arrange
    network = _build_pypsa_network()
    expression = parse_derived_value("sum(Generator.p_nom)")

    # Act
    showing = calculate_derived_value(expression, _build_values_showing_results(network), "pypsa")
    hiding = calculate_derived_value(expression, _build_values(network), "pypsa")

    # Assert
    assert showing.values[0][0] == 0.0
    assert bool(showing.is_held[0][0]) is True
    assert hiding.values[0][0] == 100.0
    assert bool(hiding.is_held[0][0]) is True


def test_a_sum_over_nothing_is_held_so_the_count_comes_from_the_operand() -> None:
    """``sum`` marks its answer held whatever it summed, so counting the reduced grid
    always gives 1. Decision 7 of the epic needs the operand's count, which separates a
    network holding no storage unit from one holding a storage unit of 0 MW."""
    # Arrange
    without = _build_pypsa_network()
    with_a_zero = _build_pypsa_network()
    with_a_zero.add_component("StorageUnit", "idle", bus="b0", carrier="gas", p_nom=0.0)
    expression = parse_derived_value("sum(StorageUnit.p_nom)")
    operand = parse_derived_value("StorageUnit.p_nom")

    # Act
    empty = calculate_derived_value(expression, _build_values(without), "pypsa")
    zero = calculate_derived_value(expression, _build_values(with_a_zero), "pypsa")
    no_rows = calculate_derived_value(operand, _build_values(without), "pypsa")
    one_row = calculate_derived_value(operand, _build_values(with_a_zero), "pypsa")

    # Assert
    assert (empty.values[0][0], bool(empty.is_held[0][0])) == (0.0, True)
    assert (zero.values[0][0], bool(zero.is_held[0][0])) == (0.0, True)
    assert int(no_rows.is_held.sum()) == 0
    assert int(one_row.is_held.sum()) == 1
