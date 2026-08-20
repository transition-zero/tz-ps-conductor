"""What every NetworkWarehouse must do, run against each adapter.

The per-adapter modules cover what only that adapter can do — git branching, the
JSON adapter's single version. What belongs here is anything both have to agree
on, so neither drifts.
"""

from __future__ import annotations

import pytest
from tz_ps_datawarehouse import NetworkWarehouse, ProjectWarehouse
from tz_ps_models import NetworkKey, NetworkModel, NetworkStatus, ProjectModel

KEY = NetworkKey(project="acme", name="baseline")


def _network() -> NetworkModel:
    return NetworkModel(project_name=KEY.project, name=KEY.name, framework_name="pypsa")


@pytest.fixture(autouse=True)
def clear_registry(monkeypatch: pytest.MonkeyPatch) -> None:
    """A stored component is rebuilt through whichever framework is registered for
    its name, so no test here may depend on what another module's import left behind."""
    monkeypatch.setattr("tz_ps_models.framework._frameworks", {})


@pytest.fixture()
def stored(networks: NetworkWarehouse, projects: ProjectWarehouse) -> NetworkWarehouse:
    """The network warehouse, holding one network at its first version."""
    projects.create(ProjectModel(name=KEY.project))
    projects.add_network(_network(), title="create network")
    return networks


class TestStatusIsStored:
    def test_a_created_network_reads_back_as_not_run(self, stored: NetworkWarehouse) -> None:
        assert stored.get_version(KEY).network.status is NetworkStatus.NOT_RUN

    @pytest.mark.parametrize("status", list(NetworkStatus))
    def test_a_status_survives_a_save(
        self, stored: NetworkWarehouse, status: NetworkStatus
    ) -> None:
        solved = _network()
        solved.status = status

        stored.update(solved, title=f"set {status.value}")

        assert stored.get_version(KEY).network.status is status
