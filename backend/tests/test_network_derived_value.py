from __future__ import annotations

from collections.abc import Callable
from typing import Any, Final

import pytest
import tz_ps_pypsa
from tz_ps_expressions import ConstraintCheckError, ConstraintSyntaxError
from tz_ps_models import DerivedValue, Framework
from tz_ps_models.expressions import Cells
from tz_ps_testing.handover_keys import build_handover_keys, build_handover_keys_with_run_values

from tests.support.waits import wait_until
from tz_ps_conductor.errors import (
    DerivedValuesNotSupportedError,
    NetworkNotSolvedError,
    RunValuesNotHeldError,
)
from tz_ps_conductor.network import Network
from tz_ps_conductor.project import Project

_PROJECT: Final = "Demo"
_NETWORK: Final = "wind"
_HOURS: Final = 4


_SOLVED_KEYS: Final = build_handover_keys_with_run_values("workflow-run/run-1/solve/output")


def _build_wind_network() -> Network:
    network = Network(name=_NETWORK, framework=tz_ps_pypsa.FRAMEWORK_NAME)
    network.project_name = _PROJECT
    network.timesteps = [f"2030-01-01T{hour:02d}:00" for hour in range(_HOURS)]
    network.add_component("Bus", "bus")
    network.add_component("Load", "demand", bus="bus", p_set=100.0)
    network.add_component(
        "Generator", "gas", bus="bus", carrier="gas", p_nom=150.0, marginal_cost=60.0
    )
    network.add_component(
        "Generator",
        "wind",
        bus="bus",
        carrier="wind",
        p_nom_extendable=True,
        capital_cost=100.0,
        p_max_pu=[0.2, 0.5, 0.8, 0.5],
    )
    return network


@pytest.fixture
def solved_wind_network() -> Network:
    """The wind network solved by ``Network.solve``, as a later read of its saved version
    gives it."""
    Project.create(_PROJECT)
    network = _build_wind_network()
    network.save(title="v1")
    run = network.solve()
    wait_until(lambda: run.find_outcome() is not None, "the solve of the wind network")
    return network.get_results()


@pytest.fixture
def handover_solved_wind_network() -> Network:
    run = _build_wind_network().solve_into_handover(
        input=build_handover_keys("workflow-run/run-1/solve/input"), target=_SOLVED_KEYS
    )
    wait_until(lambda: run.find_outcome() is not None, "the solve of the wind network")
    return Network.load_handover(_SOLVED_KEYS)


def _build_comparable(cells: Cells | None) -> tuple[Any, ...]:
    assert cells is not None
    return (
        cells.values.tolist(),
        cells.is_held.tolist(),
        cells.components,
        cells.component_types,
        cells.has_time,
    )


@pytest.mark.parametrize(
    "expression",
    [
        'sum(Generator[carrier="wind"].p_nom)',
        'sum(Generator[carrier="gas"].p) / sum(Load.p_set)',
        "Generator.p",
        "sum(Generator.p, over=components)",
        "objective()",
        'Generator["coal"].p_nom',
        "sum(Generator[p_max_pu > 0.5].p_nom)",
    ],
    ids=[
        "one-number",
        "division",
        "per-component-and-hour",
        "per-hour",
        "objective",
        "gap",
        "filter-on-a-series",
    ],
)
def test_calculate_derived_value_gives_the_cells_of_the_saved_network(
    solved_wind_network: Network, expression: str
) -> None:
    # Arrange
    derived_value = DerivedValue(name="checked", expression=expression)

    # Act
    cells = solved_wind_network.calculate_derived_value(expression)

    # Assert
    saved = Project.get(_PROJECT).calculate_derived_values(_NETWORK, derived_values=[derived_value])
    assert _build_comparable(cells) == _build_comparable(saved.results[0].cells)


@pytest.mark.parametrize(
    "expression",
    [
        "sum(supply(Generator))",
        "supply(Generator)",
        'sum(supply(Generator[carrier="wind"]))',
        "sum(capex(Generator))",
    ],
    ids=["one-sum", "per-component-and-hour", "filtered", "not-over-time"],
)
def test_calculate_derived_value_gives_the_measure_of_the_version_that_a_run_wrote(
    solved_wind_network: Network, handover_solved_wind_network: Network, expression: str
) -> None:
    # Arrange
    derived_value = DerivedValue(name="checked", expression=expression)

    # Act
    cells = handover_solved_wind_network.calculate_derived_value(expression)

    # Assert
    saved = Project.get(_PROJECT).calculate_derived_values(
        _NETWORK, version_id=solved_wind_network.version, derived_values=[derived_value]
    )
    assert _build_comparable(cells) == _build_comparable(saved.results[0].cells)


def test_calculate_derived_value_refuses_a_measure_on_a_network_read_from_the_warehouse(
    solved_wind_network: Network,
) -> None:
    """``Network.calculate_derived_value`` reads no warehouse, and a warehouse read keeps the
    version's run values in the warehouse."""
    # Act and assert
    with pytest.raises(RunValuesNotHeldError, match="'supply'"):
        solved_wind_network.calculate_derived_value("sum(supply(Generator))")


@pytest.mark.parametrize(
    ("expression", "error_type"),
    [("sum(Generator.p", ConstraintSyntaxError), ("sum(Generator.p_nmo)", ConstraintCheckError)],
    ids=["syntax", "unknown-attribute"],
)
def test_calculate_derived_value_refuses_an_expression_that_the_check_refuses(
    solved_wind_network: Network, expression: str, error_type: type[Exception]
) -> None:
    # Act and assert
    with pytest.raises(error_type):
        solved_wind_network.calculate_derived_value(expression)


@pytest.mark.parametrize(
    "expression",
    [
        "sum(Generator.p_nom_opt)",
        "sum(Generator.p_nom)",
        "sum(supply(Generator))",
        "objective()",
    ],
    ids=["result", "variable", "measure", "objective"],
)
def test_calculate_derived_value_refuses_a_result_on_a_network_that_holds_none(
    expression: str,
) -> None:
    # Arrange
    network = _build_wind_network()

    # Act and assert
    with pytest.raises(NetworkNotSolvedError, match="not_run"):
        network.calculate_derived_value(expression)


def test_calculate_derived_value_takes_an_expression_of_inputs_on_a_network_that_never_solved() -> (
    None
):
    # Arrange
    network = _build_wind_network()

    # Act
    cells = network.calculate_derived_value("sum(Generator.capital_cost)")

    # Assert
    assert cells.values.tolist() == [[100.0]]


def test_calculate_derived_value_refuses_a_framework_that_cannot_calculate_one(
    register_stub_framework: Callable[[str], Framework],
) -> None:
    # Arrange
    register_stub_framework("stub-fw")
    network = Network.parse_model(
        {"name": _NETWORK, "framework_name": "stub-fw", "status": "succeeded"}
    )

    # Act and assert
    with pytest.raises(DerivedValuesNotSupportedError, match="stub-fw"):
        network.calculate_derived_value("sum(Generator.p_nom)")
