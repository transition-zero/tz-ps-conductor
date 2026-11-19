from __future__ import annotations

import asyncio

import pytest
import tz_ps_pypsa
from tz_ps_models import (
    OBJECTIVE,
    InvalidSolveParamsError,
    NetworkStatus,
    ObjectKey,
)
from tz_ps_runner import JobStatus, SolveRun
from tz_ps_testing.handover_keys import build_handover_keys, build_handover_keys_with_run_values

from tests.support.waits import TIMEOUT_SECONDS
from tz_ps_conductor import get_object_store
from tz_ps_conductor.errors import RunValuesNotHeldError
from tz_ps_conductor.network import Network
from tz_ps_conductor.project import Project

_INPUT = build_handover_keys("workflow-run/run-1/solve/input")

_TARGET = build_handover_keys("workflow-run/run-1/solve/output")

_MEASURED_TARGET = build_handover_keys_with_run_values("workflow-run/run-1/solve/output")

_RECORDED = build_handover_keys_with_run_values("workflow-run/run-1/solve/recorded/value/network")

_RECORDED_RUN_VALUES = ObjectKey(
    "workflow-run/run-1/solve/recorded/value/network/run_values.parquet"
)

_SUPPLY = "sum(supply(Generator))"

# 50 and 80 MW of load, for one hour each.
_SUPPLY_MWH = 130.0


def _build_network() -> Network:
    """Two hours, a load of 50 and 80 MW, and gas at 10 per MWh, never saved."""
    network = Network(name="dispatch", framework=tz_ps_pypsa.FRAMEWORK_NAME)
    network.project_name = "Demo"
    network.timesteps = ("t0", "t1")
    network.add_component("Bus", "bus")
    network.add_component("Load", "demand", bus="bus", p_set=[50.0, 80.0])
    network.add_component("Generator", "gas", bus="bus", p_nom=100.0, marginal_cost=10.0)
    return network


def _wait_for(run: SolveRun) -> SolveRun:
    async def wait() -> SolveRun:
        return await run

    return asyncio.run(asyncio.wait_for(wait(), timeout=TIMEOUT_SECONDS))


def test_a_network_written_as_a_handover_loads_back_as_it_was() -> None:
    # Arrange
    network = _build_network()

    # Act
    network.write_handover(_INPUT)

    # Assert
    assert get_object_store().exists(_INPUT.series)
    assert Network.load_handover(_INPUT) == network


def test_a_solve_into_a_handover_writes_the_solved_network_and_saves_no_version() -> None:
    # Arrange
    network = _build_network()

    # Act
    run = _wait_for(network.solve_into_handover(input=_INPUT, target=_TARGET))

    # Assert
    assert run.get_status() is JobStatus.SUCCEEDED, run.find_outcome()
    solved = Network.load_handover(_TARGET)
    assert solved.model.status is NetworkStatus.SUCCEEDED
    # 130 MWh at 10 per MWh.
    assert solved.model.metadata[OBJECTIVE] == pytest.approx(1300.0)
    assert network.version is None
    assert "Demo" not in [project.name for project in Project.list_projects()]


def test_a_solve_into_a_handover_replayed_under_its_key_leaves_the_input_as_the_run_read_it() -> (
    None
):
    # Arrange
    first = _build_network()
    run = _wait_for(first.solve_into_handover(input=_INPUT, target=_TARGET, idempotency_key="k"))
    replayed = _build_network()
    replayed.add_component("Generator", "wind", bus="bus", p_nom=30.0)

    # Act
    again = replayed.solve_into_handover(input=_INPUT, target=_TARGET, idempotency_key="k")

    # Assert
    assert again.run_id == run.run_id
    assert Network.load_handover(_INPUT) == first


def test_a_solve_into_a_handover_refuses_undeclared_params_before_it_writes_the_input() -> None:
    with pytest.raises(InvalidSolveParamsError, match="no_such_option"):
        _build_network().solve_into_handover(
            input=_INPUT, target=_TARGET, params={"no_such_option": 1}
        )

    assert not get_object_store().exists(_INPUT.topology)


def _solve_into_the_measured_target() -> Network:
    run = _wait_for(_build_network().solve_into_handover(input=_INPUT, target=_MEASURED_TARGET))
    assert run.get_status() is JobStatus.SUCCEEDED, run.find_outcome()
    return Network.load_handover(_MEASURED_TARGET)


def _calculate_supply_mwh(network: Network) -> float:
    return float(network.calculate_derived_value(_SUPPLY).values[0, 0])


def test_a_network_loaded_from_a_target_that_names_run_values_gives_a_measure() -> None:
    # Act
    solved = _solve_into_the_measured_target()

    # Assert
    assert _calculate_supply_mwh(solved) == pytest.approx(_SUPPLY_MWH)


def test_a_network_written_as_a_handover_that_names_run_values_writes_its_own() -> None:
    # Arrange
    solved = _solve_into_the_measured_target()

    # Act
    solved.write_handover(_RECORDED)

    # Assert
    assert _calculate_supply_mwh(Network.load_handover(_RECORDED)) == pytest.approx(_SUPPLY_MWH)


def test_an_edit_leaves_a_network_with_no_run_values_to_read_or_write() -> None:
    # Arrange
    solved = _solve_into_the_measured_target()
    solved.write_handover(_RECORDED)

    # Act
    solved.update_component("Generator", "gas", set={"marginal_cost": 20.0})
    solved.write_handover(_RECORDED)

    # Assert
    assert not solved.has_run_values
    assert not get_object_store().exists(_RECORDED_RUN_VALUES)


def test_a_handover_whose_run_values_are_not_stored_loads_a_network_that_holds_none() -> None:
    # Arrange
    _wait_for(_build_network().solve_into_handover(input=_INPUT, target=_TARGET))
    keys = _TARGET.model_copy(update={"run_values": _MEASURED_TARGET.run_values})

    # Act
    loaded = Network.load_handover(keys)

    # Assert
    assert not loaded.has_run_values
    with pytest.raises(RunValuesNotHeldError, match="'supply'"):
        loaded.calculate_derived_value(_SUPPLY)
