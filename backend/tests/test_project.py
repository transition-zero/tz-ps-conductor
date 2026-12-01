from __future__ import annotations

import time
from collections.abc import Iterator
from contextlib import contextmanager
from dataclasses import replace
from pathlib import Path
from typing import Any

import pytest
import tz_ps_pypsa
from tz_ps_datawarehouse import (
    NetworkAlreadyExistsError,
    NetworkNotFoundError,
    NetworkWarehouse,
    ProjectAlreadyExistsError,
    ProjectNotFoundError,
    StorageConfig,
    WarehouseKind,
    build_warehouse,
)
from tz_ps_datawarehouse.duckdb_limits import DuckdbLimits
from tz_ps_models import (
    AuthoringStep,
    ComponentModel,
    InvalidNetworkValuesError,
    NetworkKey,
    NetworkModel,
    ObjectKey,
    ProjectRecord,
    VersionId,
)
from tz_ps_ports import WritableBinaryStream
from tz_ps_testing.in_memory_object_store import InMemoryObjectStore
from tz_ps_testing.warehouses import build_warehouse_dependencies

from tz_ps_conductor.dependencies import (
    get_config,
    get_evaluation_lock,
    get_series_staging_space,
    get_warehouse,
)
from tz_ps_conductor.errors import ProjectMismatchError
from tz_ps_conductor.network import Network
from tz_ps_conductor.project import Project
from tz_ps_conductor.series_patch import SeriesStagingSpace

pytestmark = pytest.mark.usefixtures("acme_framework")

FIXTURES = Path(__file__).parent / "fixtures"


def _network(name: str = "baseline", project: str = "") -> Network:
    network = Network(name=name, framework="acme-fw")
    network.project_name = project
    return network


class TestCreate:
    def test_create_persists_and_is_gettable(self) -> None:
        Project.create("acme", description="Acme's networks")
        assert Project.get("acme").description == "Acme's networks"


def _count_record_reads(monkeypatch: pytest.MonkeyPatch) -> list[str]:
    projects = get_warehouse().projects
    reads: list[str] = []
    read = projects.get

    def count_then_read(name: str) -> ProjectRecord:
        reads.append(name)
        return read(name)

    monkeypatch.setattr(projects, "get", count_then_read)
    return reads


class TestGet:
    def test_a_get_reads_no_record(self, monkeypatch: pytest.MonkeyPatch) -> None:
        # Arrange
        Project.create("acme")
        reads = _count_record_reads(monkeypatch)

        # Act
        Project.get("acme")

        # Assert
        assert reads == []

    def test_the_record_is_read_once_when_first_asked_for(
        self, monkeypatch: pytest.MonkeyPatch
    ) -> None:
        # Arrange
        Project.create("acme", description="Acme's networks")
        reads = _count_record_reads(monkeypatch)
        project = Project.get("acme")

        # Act
        description = project.description
        record = project.record

        # Assert
        assert (description, record.network_count, reads) == ("Acme's networks", 0, ["acme"])

    def test_a_name_no_project_holds_raises(self) -> None:
        with pytest.raises(ProjectNotFoundError):
            Project.get("nobody")

    def test_the_record_is_the_one_the_record_listing_holds(self) -> None:
        # Arrange
        Project.create("acme", description="Acme's networks")
        factory = Project.build_default_factory()
        (listed,) = [
            record for record in factory.list_project_records() if record.project.name == "acme"
        ]

        # Act
        found = factory.get_project_record("acme")

        # Assert
        assert found == listed


class TestListNetworks:
    def test_empty_project_has_no_networks(self) -> None:
        # Arrange
        Project.create("acme")

        # Act
        records = Project.get("acme").list_network_records()

        # Assert
        assert records == []

    def test_an_empty_project_lists_and_iterates_no_networks(self) -> None:
        # Arrange
        project = Project.create("acme")

        # Act
        listed = project.list_networks()
        iterated = list(project.iterate_networks())

        # Assert
        assert listed == []
        assert iterated == []

    def test_saved_networks_come_back_as_the_networks_saved(self) -> None:
        # Arrange
        project = Project.create("acme")
        baseline = _network(name="baseline")
        variant = _network(name="variant")
        baseline_info = project.save_network(baseline, title="v1")
        variant_info = project.save_network(variant, title="v1")

        # Act
        found = {network.name: network for network in project.list_networks()}

        # Assert
        assert found.keys() == {"baseline", "variant"}
        assert found["baseline"] == baseline
        assert found["variant"] == variant
        assert found["baseline"].version_info == baseline_info
        assert found["variant"].version_info == variant_info
        assert found["baseline"].project_name == "acme"
        assert found["variant"].project_name == "acme"

    def test_iterating_yields_the_networks_the_listing_answers(self) -> None:
        # Arrange
        project = Project.create("acme")
        project.save_network(_network(name="baseline"), title="v1")
        project.save_network(_network(name="variant"), title="v1")
        listed = sorted(project.list_networks(), key=lambda network: network.name)

        # Act
        iterated = sorted(project.iterate_networks(), key=lambda network: network.name)

        # Assert
        assert iterated == listed
        assert [network.version_info for network in iterated] == [
            network.version_info for network in listed
        ]

    def test_a_listed_network_saved_again_writes_to_the_warehouse_it_was_listed_from(
        self, tmp_path: Path
    ) -> None:
        # Arrange
        elsewhere = build_warehouse(
            build_warehouse_dependencies(StorageConfig(root_path=str(tmp_path / "elsewhere")))
        )
        project = Project.build_factory(
            elsewhere, get_series_staging_space(), get_evaluation_lock()
        ).create("acme")
        project.save_network(_network(name="baseline"), title="v1")
        (listed,) = project.list_networks()

        # Act
        info = listed.save(title="v2")

        # Assert
        key = NetworkKey(project="acme", name="baseline")
        assert info.version_number == 2
        assert elsewhere.networks.get_version(key).version == info
        assert not get_warehouse().networks.exists(key)

    def test_a_network_saved_twice_lists_at_its_second_version(self) -> None:
        # Arrange
        project = Project.create("acme")
        network = _network(name="baseline")
        project.save_network(network, title="v1")
        second = project.save_network(network, title="v2")

        # Act
        (listed,) = project.list_networks()

        # Assert
        assert listed.version_info == second


class TestGetNetwork:
    def test_a_name_nothing_is_filed_under_raises(self) -> None:
        # Arrange
        project = Project.create("acme")

        # Act / Assert
        with pytest.raises(NetworkNotFoundError):
            project.get_network("ghost")


class TestGetNetworkRecord:
    def test_a_named_version_is_read_with_the_record_creation_time(self) -> None:
        # Arrange
        project = Project.create("acme")
        network = _network(name="baseline")
        first = project.save_network(network, title="v1")
        time.sleep(1.1)  # git dates a commit to the whole second
        project.save_network(network, title="v2")

        # Act
        earlier = project.get_network_record("baseline", version_id=first.version_id)

        # Assert
        assert earlier.version.version_id == first.version_id
        assert earlier.version.version_number == 1
        assert earlier.created_at == project.get_network_record("baseline").created_at


class TestSaveNetwork:
    def test_first_save_creates_the_network(self) -> None:
        project = Project.create("acme")
        network = _network(name="baseline")
        info = project.save_network(network, title="Initial version")
        assert info.version_number == 1
        assert network.version == info.version_id

    def test_second_save_updates_the_existing_network(self) -> None:
        project = Project.create("acme")
        network = _network(name="baseline")
        project.save_network(network, title="v1")
        info = project.save_network(network, title="v2")
        assert info.version_number == 2

    def test_saving_a_network_belonging_to_a_different_project_raises(self) -> None:
        Project.create("acme")
        other = Project.create("other")
        network = _network(name="baseline", project="acme")
        with pytest.raises(ProjectMismatchError, match="not 'other'"):
            other.save_network(network, title="v1")

    def test_a_failed_save_does_not_leave_project_name_stamped(self) -> None:
        # save_network must stamp network.project_name before calling the
        # warehouse (it decides where to file the network), but if that
        # call fails the stamp should be reverted - the caller's Network
        # shouldn't be left mutated by a save that didn't happen.
        project = Project.create("acme")
        project.save_network(_network(name="baseline"), title="v1")

        duplicate = _network(name="baseline", project="")
        with pytest.raises(NetworkAlreadyExistsError):
            project.save_network(duplicate, title="v1 again")
        assert duplicate.project_name == ""

    def test_a_failed_save_leaves_an_explicit_project_name_untouched(self) -> None:
        # When the network already names this project explicitly (nothing
        # to stamp), a failed save must not touch project_name at all.
        project = Project.create("acme")
        project.save_network(_network(name="baseline"), title="v1")

        duplicate = _network(name="baseline", project="acme")
        with pytest.raises(NetworkAlreadyExistsError):
            project.save_network(duplicate, title="v1 again")
        assert duplicate.project_name == "acme"


STEP = AuthoringStep(workflow_run_id="workflow-run-1", step_key="save")


class _SeriesComponent(ComponentModel):
    series_fields = frozenset({"p_max_pu"})


def _misaligned() -> Network:
    network = _network(name="misaligned")
    network.model.timesteps = ("2025", "2030", "2035")
    component = _SeriesComponent(name="g1", component_type="Generator")
    component.p_max_pu = (0.5, 0.5)
    network.model.add_or_replace(component)
    return network


class TestSaveStepVersion:
    """A workflow step's save of ``as_new_version_of``: a child of the pinned version that
    becomes current only while that version is still current."""

    def _saved_by_the_step(self, project: Project, network: Network, pinned: VersionId) -> Any:
        return project.save_step_version(
            network, "baseline", parent_version_id=pinned, title="workflow save", authored_by=STEP
        )

    def test_the_version_is_a_child_of_the_pinned_version_and_names_the_step(self) -> None:
        # Arrange
        project = Project.create("acme")
        pinned = project.save_network(_network(name="baseline"), title="v1")

        # Act
        info = self._saved_by_the_step(project, _network(name="raised"), pinned.version_id)

        # Assert
        assert (info.parent_version_id, info.authoring_step) == (pinned.version_id, STEP)
        assert project.get_network_record("baseline").version.version_id == info.version_id

    def test_a_save_after_another_save_keeps_both_and_current_stays_at_the_other(self) -> None:
        # Arrange
        project = Project.create("acme")
        pinned = project.save_network(_network(name="baseline"), title="v1")
        held = project.get_network("baseline")
        held.description = "another writer's edit"
        theirs = project.save_network(held, title="theirs")

        # Act
        written = self._saved_by_the_step(project, _network(name="raised"), pinned.version_id)

        # Assert
        listed = {version.version_id for version in project.list_versions("baseline")}
        assert {theirs.version_id, written.version_id} <= listed
        assert project.get_network_record("baseline").version.version_id == theirs.version_id

    def test_a_network_the_checks_refuse_writes_nothing(self) -> None:
        # Arrange
        project = Project.create("acme")
        pinned = project.save_network(_network(name="baseline"), title="v1")

        # Act
        with pytest.raises(InvalidNetworkValuesError, match="2 values.*3 timesteps"):
            self._saved_by_the_step(project, _misaligned(), pinned.version_id)

        # Assert
        assert len(project.list_versions("baseline")) == 1


class TestSaveNetworkAs:
    """A workflow step's save of ``as_new_network``: the first version of a network that
    names the step, so a replay of the step finds it."""

    def _saved_as(self, project: Project, network: Network, step: AuthoringStep = STEP) -> Any:
        return project.save_network_as(network, "raised", title="workflow save", authored_by=step)

    def test_the_first_version_names_the_step(self) -> None:
        # Arrange
        Project.create("acme")
        branch = Project.create("branch")

        # Act
        info = self._saved_as(branch, _network(name="baseline", project="acme"))

        # Assert
        assert info.authoring_step == STEP
        assert branch.get_network("raised").version_info == info

    def test_the_network_given_is_left_as_it_was(self) -> None:
        project = Project.create("acme")
        network = _network(name="baseline", project="acme")

        self._saved_as(project, network)

        assert (network.name, network.project_name, network.version) == ("baseline", "acme", None)

    def test_a_replay_of_the_step_answers_the_first_version_it_saved(self) -> None:
        # Arrange
        project = Project.create("acme")
        first = self._saved_as(project, _network())
        later = project.get_network("raised")
        later.description = "a later edit"
        project.save_network(later, title="v2")

        # Act
        again = self._saved_as(project, _network())

        # Assert
        assert again == first
        assert len(project.list_versions("raised")) == 2

    def test_a_name_a_person_holds_is_refused(self) -> None:
        project = Project.create("acme")
        project.save_network(_network(name="raised"), title="theirs")

        with pytest.raises(NetworkAlreadyExistsError):
            self._saved_as(project, _network())

    def test_a_name_another_step_holds_is_refused(self) -> None:
        project = Project.create("acme")
        self._saved_as(project, _network())
        other = AuthoringStep(workflow_run_id="workflow-run-2", step_key="save")

        with pytest.raises(NetworkAlreadyExistsError):
            self._saved_as(project, _network(), other)

    def test_a_network_the_checks_refuse_writes_nothing(self) -> None:
        project = Project.create("acme")

        with pytest.raises(InvalidNetworkValuesError, match="2 values.*3 timesteps"):
            self._saved_as(project, _misaligned())

        assert project.has_network("raised") is False


class TestStamps:
    def test_a_new_project_reports_equal_stamps(self) -> None:
        # Act
        project = Project.create("acme")

        # Assert
        assert project.created_at == project.updated_at


class TestUpdateDescription:
    def test_it_changes_the_description_and_keeps_created_at(self) -> None:
        # Arrange
        project = Project.create("acme")
        created_at = project.created_at
        time.sleep(1.1)  # git dates a commit to the whole second

        # Act
        project.update_description("2035 pathways")

        # Assert
        assert project.description == "2035 pathways"
        assert project.created_at == created_at
        assert project.updated_at > created_at
        assert Project.get("acme").description == "2035 pathways"

    def test_the_record_carries_the_new_description(self) -> None:
        # Arrange
        project = Project.create("acme")

        # Act
        project.update_description("2035 pathways")

        # Assert
        assert project.record.project.description == "2035 pathways"


class TestRename:
    def test_it_answers_to_the_new_name_and_keeps_its_description_and_created_at(self) -> None:
        # Arrange
        project = Project.create("acme", description="2030 pathways")
        created_at = project.created_at
        time.sleep(1.1)  # git dates a commit to the whole second

        # Act
        project.rename("zenith")

        # Assert
        assert project.name == "zenith"
        assert project.record.project.name == "zenith"
        assert project.description == "2030 pathways"
        assert project.created_at == created_at
        assert project.updated_at > created_at
        assert Project.get("zenith").description == "2030 pathways"

    def test_its_networks_are_read_under_the_new_name(self) -> None:
        # Arrange
        project = Project.create("acme")
        project.save_network(_network(name="baseline"), title="v1")

        # Act
        project.rename("zenith")

        # Assert
        assert project.get_network("baseline").project_name == "zenith"
        assert [record.key for record in project.list_network_records()] == [
            NetworkKey(project="zenith", name="baseline")
        ]

    def test_a_description_is_written_with_the_name(self) -> None:
        # Arrange
        project = Project.create("acme", description="2030 pathways")

        # Act
        project.rename("zenith", description="2035 pathways")

        # Assert
        assert project.description == "2035 pathways"
        assert Project.get("zenith").description == "2035 pathways"

    def test_a_taken_name_raises_and_moves_nothing(self) -> None:
        # Arrange
        project = Project.create("acme")
        Project.create("zenith")

        # Act / Assert
        with pytest.raises(ProjectAlreadyExistsError):
            project.rename("zenith")
        assert project.name == "acme"
        assert Project.get("acme").name == "acme"


class TestDeleteNetwork:
    def test_a_deleted_network_is_gone(self) -> None:
        # Arrange
        project = Project.create("acme")
        project.save_network(_network(name="baseline"), title="v1")
        project.save_network(_network(name="other"), title="v1")

        # Act
        project.delete_network("baseline")

        # Assert
        with pytest.raises(NetworkNotFoundError):
            project.get_network("baseline")
        assert [record.key.name for record in project.list_network_records()] == ["other"]


class TestDeleteNetworkVersion:
    @pytest.fixture()
    def project(self) -> Project:
        """``baseline`` has a root, an abandoned child of it, and a current child of it."""
        project = Project.create("acme")
        network = _network(name="baseline")
        project.save_network(network, title="root")
        project.save_network(network, title="abandoned")
        root = project.list_versions("baseline")[0].version_id
        project.save_network(project.get_network("baseline", version_id=root), title="current")
        return project

    def _find_version(self, project: Project, title: str) -> VersionId:
        (found,) = [info for info in project.list_versions("baseline") if info.title == title]
        return found.version_id

    def test_a_name_nothing_is_filed_under_raises(self, project: Project) -> None:
        with pytest.raises(NetworkNotFoundError):
            project.delete_network_version("ghost", VersionId("no-such-version"))


class TestList:
    def test_it_answers_every_project_as_a_project(self) -> None:
        # Arrange
        Project.create("zeta")
        Project.create("alpha")

        # Act
        found = Project.build_default_factory().list_projects()

        # Assert
        assert all(isinstance(project, Project) for project in found)
        assert [project.name for project in found] == ["alpha", "zeta"]

    def test_a_listed_project_can_be_described(self) -> None:
        # Arrange
        Project.create("acme")
        (listed,) = [
            project
            for project in Project.build_default_factory().list_projects()
            if project.name == "acme"
        ]

        # Act
        listed.update_description("2035 pathways")

        # Assert
        assert Project.get("acme").description == "2035 pathways"

    def test_it_returns_every_project_by_name(self) -> None:
        # Arrange
        zeta = Project.create("zeta")
        alpha = Project.create("alpha")

        # Act
        found = Project.build_default_factory().list_project_records()

        # Assert
        assert all(isinstance(record, ProjectRecord) for record in found)
        assert [record.project.name for record in found] == ["alpha", "zeta"]
        assert [record.created_at for record in found] == [alpha.created_at, zeta.created_at]

    def test_the_classmethod_lists_over_the_shared_warehouse(self) -> None:
        # Arrange
        Project.create("acme")

        # Act
        found = Project.list_projects()

        # Assert
        assert [project.name for project in found] == ["acme"]


class TestTheUnassignedProject:
    def test_it_takes_a_description(self) -> None:
        # Arrange
        project = Project.create("")

        # Act
        project.update_description("old work")

        # Assert
        assert Project.get("").description == "old work"


class TestAWriteIntoAnAbsentUnassignedProject:
    def test_it_is_absent_until_a_network_is_written(self, warehouse_kind: WarehouseKind) -> None:
        # Act / Assert
        with pytest.raises(ProjectNotFoundError):
            Project.get("")

    def test_a_saved_network_creates_it(self, warehouse_kind: WarehouseKind) -> None:
        # Act
        _network().save(title="v1")

        # Assert
        assert [record.key.name for record in Project.get("").list_network_records()] == [
            "baseline"
        ]

    def test_an_imported_network_creates_it(self, warehouse_kind: WarehouseKind) -> None:
        # Arrange
        network = Network.load_network_file("pypsa", FIXTURES / "example_3.nc", name="iberia")

        # Act
        network.save(title="Import example_3.nc")

        # Assert
        assert [record.key.name for record in Project.get("").list_network_records()] == ["iberia"]

    def test_a_copied_network_creates_it(self, warehouse_kind: WarehouseKind) -> None:
        # Arrange
        Project.create("acme").save_network(_network(project="acme"), title="v1")

        # Act
        Project.get("acme").copy_network("baseline", to_project="", to_name="loose")

        # Assert
        assert [record.key.name for record in Project.get("").list_network_records()] == ["loose"]

    def test_a_copy_lands_when_another_opening_deletes_it_before_the_write(
        self, warehouse_kind: WarehouseKind
    ) -> None:
        # Arrange
        warehouse = get_warehouse()
        networks = _OpenedAgainBeforeTheFirstWriteIntoTheUnassignedProject(warehouse.networks)
        projects = Project.build_factory(
            replace(warehouse, networks=networks),
            get_series_staging_space(),
            get_evaluation_lock(),
        )
        projects.create("acme").save_network(_network(project="acme"), title="v1")

        # Act
        projects.get("acme").copy_network("baseline", to_project="", to_name="loose")

        # Assert
        assert networks.has_opened
        assert [record.key.name for record in Project.get("").list_network_records()] == ["loose"]


class _OpenedAgainBeforeTheFirstWriteIntoTheUnassignedProject:
    """Opens the warehouse as another process would, after the conductor has created the
    empty name and before its write lands there."""

    def __init__(self, networks: NetworkWarehouse) -> None:
        self._networks = networks
        self.has_opened = False

    def add(self, network: NetworkModel, *args: Any, **kwargs: Any) -> Any:
        if network.project_name == "" and not self.has_opened:
            self.has_opened = True
            build_warehouse(build_warehouse_dependencies(get_config(StorageConfig))).stop()
        return self._networks.add(network, *args, **kwargs)

    def __getattr__(self, name: str) -> Any:
        return getattr(self._networks, name)


class _RecordingObjectStore(InMemoryObjectStore):
    def __init__(self) -> None:
        super().__init__()
        self.written: list[ObjectKey] = []

    @contextmanager
    def open_for_write(self, key: ObjectKey) -> Iterator[WritableBinaryStream]:
        self.written.append(key)
        with super().open_for_write(key) as stream:
            yield stream


def _build_load_network() -> NetworkModel:
    network = NetworkModel(
        project_name="acme",
        name="baseline",
        framework_name=tz_ps_pypsa.FRAMEWORK_NAME,
        timesteps=("t0", "t1"),
    )
    network.add_or_replace(ComponentModel(component_type="Bus", name="zone_1"))
    load: dict[str, Any] = {"component_type": "Load", "name": "demand", "bus": "zone_1"}
    network.add_or_replace(ComponentModel(**load))
    return network


class TestWriteSeries:
    def test_the_change_is_staged_in_the_factorys_own_object_store(self, tmp_path: Path) -> None:
        # Arrange
        store = _RecordingObjectStore()
        staging_space = SeriesStagingSpace(store, DuckdbLimits.build_default(tmp_path))
        project = Project.build_factory(
            get_warehouse(), staging_space, get_evaluation_lock()
        ).create("acme")
        get_warehouse().networks.add(_build_load_network(), "create network")

        # Act
        project.write_series(
            "baseline",
            {"loads": {"p_set": {"demand": [30.0, 20.0]}}},
            title="update series",
            staging_id="a-request",
        )

        # Assert
        assert store.written == [ObjectKey("upload/a-request/series.parquet")]


def test_a_network_hands_out_a_project_that_reads_its_record_again() -> None:
    """A network holds the project it was read through, so a record held with it would
    answer a caller after another writer changed it."""
    # Arrange
    owner = Project.create("acme", description="the first description")
    owner.save_network(_network(name="baseline", project="acme"), title="v1")
    network = owner.get_network("baseline")
    assert network.project.description == "the first description"

    # Act
    Project.get("acme").update_description("the second description")

    # Assert
    assert network.project.description == "the second description"
