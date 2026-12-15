from unittest.mock import MagicMock

import pytest
import tz_ps_models.framework as framework_registry
from tz_ps_datawarehouse import SolveResult
from tz_ps_models import DerivedValue, NetworkModel, NetworkStatus, RunAttempt
from tz_ps_testing.stub_framework import StubFramework

from tz_ps_conductor.dependencies import get_warehouse
from tz_ps_conductor.network import Network
from tz_ps_conductor.project import Project

_FRAMEWORK = "energy-fw"


class _WeightedFramework(StubFramework):
    def __init__(self, energy_weighting_name: str | None) -> None:
        super().__init__(_FRAMEWORK)
        self._energy_weighting_name = energy_weighting_name

    @property
    def snapshot_weighting_names(self) -> tuple[str, ...]:
        return ("cost", "energy")

    @property
    def energy_weighting_name(self) -> str | None:
        return self._energy_weighting_name

    def find_value_lookup(self, network: NetworkModel | None) -> MagicMock:
        return MagicMock()


def _calculate_total_timestep_weight(
    monkeypatch: pytest.MonkeyPatch, energy_weighting_name: str | None
) -> object:
    framework = _WeightedFramework(energy_weighting_name)
    monkeypatch.setitem(framework_registry._frameworks, framework.normalised_name, framework)
    project = Project.create("acme")
    network = Network(name="baseline", framework=_FRAMEWORK)
    network.timesteps = ["t0", "t1"]
    network.snapshot_weightings = {"cost": [4.0, 4.0], "energy": [3.0, 1.0]}
    info = project.save_network(network, title="v1")
    get_warehouse().networks.update(
        NetworkModel(project_name="acme", name="baseline", framework_name=_FRAMEWORK).network_key,
        SolveResult(RunAttempt(run_id="run-1", attempt_id="job-1")),
        "results of run-1",
        status=NetworkStatus.SUCCEEDED,
        parent_version_id=info.version_id,
    )
    results = project.calculate_derived_values(
        "baseline",
        derived_values=[DerivedValue(name="hours", expression="total_timestep_weight()")],
    )
    (result,) = results.results
    assert result.cells is not None, result.problem
    return result.cells.values.tolist()


def test_a_derived_value_counts_energy_by_the_weighting_the_framework_names(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    # Act
    found = _calculate_total_timestep_weight(monkeypatch, "energy")

    # Assert
    assert found == [[4.0]]


def test_a_derived_value_counts_each_snapshot_1_where_the_framework_names_no_energy_weighting(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    # Act
    found = _calculate_total_timestep_weight(monkeypatch, None)

    # Assert
    assert found == [[2.0]]
