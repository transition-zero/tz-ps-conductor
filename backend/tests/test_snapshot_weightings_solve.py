from __future__ import annotations

import pytest
import tz_ps_pypsa
from tz_ps_models.errors import InvalidSnapshotWeightingsError
from tz_ps_pypsa.methods import OPTIMIZE, PF
from tz_ps_runner import JobStatus

from tests.support.waits import wait_until
from tz_ps_composer import Network


def _build_labels(count: int) -> list[str]:
    return [f"2030-01-{1 + index // 24:02d}T{index % 24:02d}:00:00" for index in range(count)]


def _build_network(weightings: dict[str, list[float]]) -> Network:
    count = len(next(iter(weightings.values())))
    network = Network("baseline", tz_ps_pypsa.FRAMEWORK_NAME)
    network.project_name = "acme"
    network.timesteps = _build_labels(count)
    network.add_component("Bus", "electricity")
    network.add_component("Load", "demand", bus="electricity", p_set=10.0)
    network.add_component("Generator", "gas", bus="electricity", p_nom=100.0, marginal_cost=10.0)
    network.snapshot_weightings = weightings
    return network


def test_a_solve_refuses_an_objective_weighting_of_0_located_at_each_snapshot() -> None:
    # Arrange
    network = _build_network({"objective": [3.0, 0.0, 3.0, 0.0]})

    # Act
    with pytest.raises(InvalidSnapshotWeightingsError) as refused:
        network.solve()

    # Assert
    assert [problem.location for problem in refused.value.problems] == [
        "objective[1]",
        "objective[3]",
    ]


def test_an_optimize_solve_refuses_an_objective_weighting_of_0() -> None:
    # Arrange
    network = _build_network({"objective": [3.0, 0.0, 3.0, 3.0]})

    # Act
    with pytest.raises(InvalidSnapshotWeightingsError):
        network.solve(method=OPTIMIZE)


def test_a_power_flow_solves_with_an_objective_weighting_of_0() -> None:
    # Arrange
    network = _build_network({"objective": [3.0, 0.0, 3.0, 3.0]})

    # Act
    run = network.solve(method=PF)

    # Assert
    wait_until(lambda: run.find_outcome() is not None, "the run's outcome")
    assert run.get_status() is JobStatus.SUCCEEDED, run.find_outcome()


def test_a_solve_refusal_names_the_snapshot_by_its_label() -> None:
    # Arrange
    network = _build_network({"objective": [3.0, 0.0, 3.0, 3.0]})

    # Act
    with pytest.raises(InvalidSnapshotWeightingsError) as refused:
        network.solve()

    # Assert
    (problem,) = refused.value.problems
    assert "2030-01-01T01:00:00" in problem.message


def test_a_solve_refusal_names_at_most_20_snapshots() -> None:
    # Arrange
    network = _build_network({"objective": [0.0] * 25})

    # Act
    with pytest.raises(InvalidSnapshotWeightingsError) as refused:
        network.solve()

    # Assert
    assert [problem.location for problem in refused.value.problems] == [
        f"objective[{index}]" for index in range(20)
    ]


@pytest.mark.parametrize("weighting", ["generators", "stores"])
def test_a_generators_or_stores_weighting_of_0_solves(weighting: str) -> None:
    # Arrange
    network = _build_network({weighting: [3.0, 0.0, 3.0, 3.0]})

    # Act
    run = network.solve()

    # Assert
    wait_until(lambda: run.find_outcome() is not None, "the run's outcome")
    assert run.get_status() is JobStatus.SUCCEEDED, run.find_outcome()
