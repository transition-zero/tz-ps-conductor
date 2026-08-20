"""What every NetworkWarehouse must do, run against each adapter.

The per-adapter modules cover what only that adapter can do — git branching, the
JSON adapter's single version. What belongs here is anything both have to agree
on, so neither drifts.
"""

from __future__ import annotations

import pytest
from tz_ps_datawarehouse import (
    NetworkWarehouse,
    ProjectWarehouse,
    UnknownNetworkError,
    UnknownVersionError,
)
from tz_ps_models import (
    NetworkKey,
    NetworkModel,
    NetworkStatus,
    ProjectModel,
    RunId,
    VersionId,
)

KEY = NetworkKey(project="acme", name="baseline")
RUN = RunId("run-1")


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


class TestAddAuthoredVersion:
    """A solve appends a version off the input it read. Whether that version
    becomes the latest one is the adapter's own business, and is covered in each
    adapter's module."""

    def test_the_version_records_the_run_that_wrote_it(self, stored: NetworkWarehouse) -> None:
        parent = stored.get_version(KEY).version

        info = stored.add_authored_version(
            _network(), title="results", run_id=RUN, parent_version_id=parent.version_id
        )

        assert info.authoring_run_id == RUN

    def test_a_version_a_person_saved_names_no_run(self, stored: NetworkWarehouse) -> None:
        assert stored.update(_network(), title="add wind").authoring_run_id is None

    def test_the_version_hangs_off_the_parent_it_was_given(self, stored: NetworkWarehouse) -> None:
        parent = stored.get_version(KEY).version

        info = stored.add_authored_version(
            _network(), title="results", run_id=RUN, parent_version_id=parent.version_id
        )

        assert info.parent_version_id == parent.version_id

    def test_the_version_is_readable_by_its_own_id(self, stored: NetworkWarehouse) -> None:
        parent = stored.get_version(KEY).version
        solved = _network()
        solved.status = NetworkStatus.SUCCEEDED

        info = stored.add_authored_version(
            solved, title="results", run_id=RUN, parent_version_id=parent.version_id
        )

        read = stored.get_version(KEY, version_id=info.version_id)
        assert read.network.status is NetworkStatus.SUCCEEDED
        assert read.version.authoring_run_id == RUN

    def test_an_unknown_parent_is_refused(self, stored: NetworkWarehouse) -> None:
        with pytest.raises(UnknownVersionError):
            stored.add_authored_version(
                _network(), title="results", run_id=RUN, parent_version_id=VersionId("nope")
            )

    def test_an_unknown_network_is_refused(self, networks: NetworkWarehouse) -> None:
        parent = VersionId("whatever")
        with pytest.raises(UnknownNetworkError):
            networks.add_authored_version(
                _network(), title="results", run_id=RUN, parent_version_id=parent
            )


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
