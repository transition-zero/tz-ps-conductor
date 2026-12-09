from __future__ import annotations

from collections.abc import Callable
from typing import Any, Final

import pytest
import tz_ps_pypsa
from tz_ps_expressions import parse_derived_value
from tz_ps_models import (
    ConstraintCheckError,
    ConstraintSyntaxError,
    DerivedValue,
    Framework,
    NetworkModel,
)
from tz_ps_models.expressions import Cells
from tz_ps_testing.handover_keys import build_handover_keys, build_handover_keys_with_run_values

import tz_ps_conductor.network as network_module
from tests.support.waits import wait_until
from tz_ps_conductor import dependencies
from tz_ps_conductor.derived_value_results import build_network_values
from tz_ps_conductor.errors import (
    DerivedValuesNotSupportedError,
    NetworkNotSolvedError,
    RunValuesNotHeldError,
)
from tz_ps_conductor.expression_checks import has_result_reference
from tz_ps_conductor.network import Network
from tz_ps_conductor.project import Project
from tz_ps_conductor.read_limits import BYTES_PER_HELD_NUMBER, ReadLimits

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
    ],
    ids=["one-number", "division", "per-component-and-hour", "per-hour", "objective", "gap"],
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


def test_calculate_derived_value_on_a_network_built_in_memory_reads_no_config(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Nothing below the composition root reads config, so a bad storage section cannot
    refuse a formula over a network no project holds."""
    # Arrange
    network = _build_wind_network()

    def read_no_config(*_: object) -> None:
        raise AssertionError("the formula read the config")

    monkeypatch.setattr(network_module, "get_config", read_no_config)

    # Act
    cells = network.calculate_derived_value("Generator['gas'].marginal_cost")

    # Assert
    assert cells.values.tolist() == [[60.0] * _HOURS]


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


def test_calculate_derived_value_refuses_an_unknown_attribute_on_a_network_that_never_solved() -> (
    None
):
    """A misspelt name is refused as a name, not reported as a result that needs a solve."""
    # Arrange
    network = _build_wind_network()

    # Act and assert
    with pytest.raises(ConstraintCheckError, match="p_nmo"):
        network.calculate_derived_value("sum(Generator.p_nmo)")


def test_an_unknown_attribute_is_not_read_as_a_result() -> None:
    # Arrange
    values = build_network_values(_build_wind_network().model, None)
    assert values is not None

    # Act
    is_result = has_result_reference(
        parse_derived_value("sum(Generator.p_nmo)"), values, values.framework
    )

    # Assert
    assert is_result is False


def test_calculate_derived_value_refuses_an_unset_input_that_has_no_default() -> None:
    """The editor's check refuses this, so a calculation refuses it too (decision 4c), where
    Project.calculate_derived_values gives the mean of the generators that hold one."""
    # Arrange
    network = _build_wind_network()
    network.update_component("Generator", "gas", set={"ramp_limit_up": 0.4})

    # Act and assert
    with pytest.raises(ConstraintCheckError, match="`wind` has no ramp_limit_up"):
        network.calculate_derived_value("mean(Generator.ramp_limit_up)")


@pytest.mark.calliope
def test_calculate_derived_value_refuses_an_input_that_the_network_holds_for_each_label() -> None:
    """Without the check over the network this gives a held 0.0, which is the registry
    default and not the 100.0 the network holds."""
    # Arrange
    import tz_ps_calliope  # noqa: F401, PLC0415

    network = Network(name="model", framework="calliope")
    network.add_component("Node", "region1")
    network.add_component(
        "Tech", "ccgt", base_tech="supply", **{"carrier_out[carriers=power]": True}
    )
    network.add_component(
        "TechNode",
        "ccgt@region1",
        tech="ccgt",
        node="region1",
        **{"flow_cap_max[carriers=power]": 100.0},
    )

    # Act and assert
    with pytest.raises(ConstraintCheckError, match="held for each of its carriers"):
        network.calculate_derived_value("sum(TechNode.flow_cap_max)")


def test_calculate_derived_value_refuses_a_filter_on_an_attribute_held_per_timestep(
    solved_wind_network: Network,
) -> None:
    """The editor refuses this filter and add_step refuses it, so a direct call refuses it too
    (decision 4c), where Project.calculate_derived_values gives cells for it."""
    # Act and assert
    with pytest.raises(ConstraintCheckError, match="`p_max_pu` can hold a value per timestep"):
        solved_wind_network.calculate_derived_value("sum(Generator[p_max_pu > 0.5].p_nom)")


def test_a_network_on_a_framework_this_host_lacks_has_its_measures_left_unchecked(
    unregister_framework: Callable[[str], None],
) -> None:
    # Arrange
    unregister_framework("Calliope")
    held = DerivedValue(name="generated", expression="sum(supply(TechNode))")
    network = Network.parse_model(
        NetworkModel(name="n", framework_name="Calliope", derived_values=(held,))
    )

    # Act
    network.validate()


def test_a_derived_value_too_large_to_read_leaves_the_others_their_cells(
    solved_wind_network: Network, monkeypatch: pytest.MonkeyPatch
) -> None:
    """One derived value the read cap refuses answers its problem in place of its cells, as
    a derived value the language refuses does. The request does not fail, and the derived
    values beside it keep their numbers."""
    # Arrange
    largest_one = ReadLimits(1_000 + BYTES_PER_HELD_NUMBER, 1_000)
    monkeypatch.setattr(dependencies, "_read_limits", largest_one)
    small = DerivedValue(name="one", expression="1")
    large = DerivedValue(name="each", expression="Generator.p_max_pu")

    # Act
    answered = Project.get(_PROJECT).calculate_derived_values(
        _NETWORK, derived_values=[small, large]
    )

    # Assert
    assert answered.results[0].cells is not None
    assert answered.results[1].cells is None
    assert answered.results[1].problem is not None
    assert "more than" in answered.results[1].problem.message
