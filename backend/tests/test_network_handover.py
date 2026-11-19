from __future__ import annotations

import asyncio

import pytest
import tz_ps_pypsa
from tz_ps_models import (
    OBJECTIVE,
    HandoverKeys,
    InvalidSolveParamsError,
    NetworkStatus,
    ObjectKey,
)
from tz_ps_runner import JobStatus, SolveRun

from tests.support.waits import TIMEOUT_SECONDS
from tz_ps_conductor import get_object_store
from tz_ps_conductor.network import Network
from tz_ps_conductor.project import Project


def _build_keys(prefix: str) -> HandoverKeys:
    return HandoverKeys(
        topology=ObjectKey(f"{prefix}/topology.json"), series=ObjectKey(f"{prefix}/series.parquet")
    )


_INPUT = _build_keys("workflow-run/run-1/solve/input")

_TARGET = _build_keys("workflow-run/run-1/solve/output")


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
