from __future__ import annotations

import time
from collections.abc import Iterator
from contextlib import contextmanager
from pathlib import Path
from typing import Any

import pytest
import tz_ps_pypsa
from tz_ps_datawarehouse import (
    NetworkAlreadyExistsError,
    NetworkNotFoundError,
    ProjectAlreadyExistsError,
    ProjectHasNetworksError,
    ProjectNotFoundError,
    ReservedProjectError,
    StorageConfig,
    VersionConflictError,
    build_warehouse,
)
from tz_ps_datawarehouse.duckdb_limits import DuckdbLimits
from tz_ps_models import (
    ComponentModel,
    NetworkKey,
    NetworkModel,
    ObjectKey,
    ProjectRecord,
    VersionId,
)
from tz_ps_ports import WritableBinaryStream
from tz_ps_testing.in_memory_object_store import InMemoryObjectStore

from tz_ps_composer import CurrentVersionCannotBeDeletedError
from tz_ps_composer.dependencies import get_series_staging_space, get_warehouse
from tz_ps_composer.errors import ProjectMismatchError
from tz_ps_composer.network import Network
from tz_ps_composer.project import Project
from tz_ps_composer.series_patch import SeriesStagingSpace

pytestmark = pytest.mark.usefixtures("acme_framework")


def _network(name: str = "baseline", project: str = "") -> Network:
    network = Network(name=name, framework="acme-fw")
    network.project_name = project
    return network


class TestCreate:
    def test_create_persists_and_is_gettable(self) -> None:
        Project.create("acme", description="Acme's networks")
        assert Project.get("acme").description == "Acme's networks"

    def test_create_returns_a_project(self) -> None:
        project = Project.create("acme")
        assert project.name == "acme"


class TestGet:
    def test_get_unknown_raises(self) -> None:
        with pytest.raises(ProjectNotFoundError):
            Project.get("ghost")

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

    def test_the_record_of_an_unknown_name_raises(self) -> None:
        # Arrange
        factory = Project.build_default_factory()

        # Act / Assert
        with pytest.raises(ProjectNotFoundError):
            factory.get_project_record("ghost")


class TestListNetworks:
    def test_empty_project_has_no_networks(self) -> None:
        # Arrange
        Project.create("acme")

        # Act
        records = Project.get("acme").list_network_records()

        # Assert
        assert records == []

    def test_lists_saved_networks(self) -> None:
        # Arrange
        project = Project.create("acme")
        project.save_network(_network(name="baseline"), title="Initial version")

        # Act
        records = project.list_network_records()

        # Assert
        assert [record.key for record in records] == [NetworkKey(project="acme", name="baseline")]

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
        elsewhere = build_warehouse(StorageConfig(root_path=str(tmp_path / "elsewhere")))
        project = Project.build_factory(elsewhere, get_series_staging_space()).create("acme")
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
    def test_loads_the_latest_version_and_stamps_the_version_id(self) -> None:
        project = Project.create("acme")
        network = _network(name="baseline")
        info = project.save_network(network, title="v1")
        loaded = project.get_network("baseline")
        assert loaded == network
        assert loaded.version == info.version_id
        assert loaded.project_name == "acme"

    def test_loads_a_specific_version(self) -> None:
        project = Project.create("acme")
        info = project.save_network(_network(name="baseline"), title="v1")
        loaded = project.get_network("baseline", version_id=info.version_id)
        assert loaded.version == info.version_id

    def test_a_loaded_network_can_be_saved_again_as_an_update(self) -> None:
        project = Project.create("acme")
        project.save_network(_network(name="baseline"), title="v1")
        loaded = project.get_network("baseline")
        second_info = project.save_network(loaded, title="v2")
        assert second_info.version_number == 2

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

    def test_saving_a_network_with_no_project_set_stamps_it(self) -> None:
        project = Project.create("acme")
        network = _network(name="baseline", project="")
        project.save_network(network, title="v1")
        assert network.project_name == "acme"

    def test_saving_a_network_belonging_to_a_different_project_raises(self) -> None:
        Project.create("acme")
        other = Project.create("other")
        network = _network(name="baseline", project="acme")
        with pytest.raises(ProjectMismatchError, match="not 'other'"):
            other.save_network(network, title="v1")

    def test_saving_a_duplicate_new_network_raises(self) -> None:
        project = Project.create("acme")
        project.save_network(_network(name="baseline"), title="v1")
        with pytest.raises(NetworkAlreadyExistsError):
            project.save_network(_network(name="baseline"), title="v1 again")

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


class TestASaveGuardedOnTheVersionItRead:
    def test_a_save_naming_a_displaced_version_raises(self) -> None:
        # Arrange
        project = Project.create("acme")
        held = _network(name="baseline")
        read = project.save_network(held, title="v1").version_id
        displacing = project.get_network("baseline")
        displacing.save(title="displacing")

        # Act / Assert
        with pytest.raises(VersionConflictError):
            project.save_network(held, title="stale", expected_version_id=read)
        assert project.get_network_record("baseline").version.version_id == displacing.version

    def test_a_network_saved_at_the_current_version_lands(self) -> None:
        # Arrange
        project = Project.create("acme")
        network = _network(name="baseline")
        read = project.save_network(network, title="v1").version_id

        # Act
        info = network.save(title="guarded", expected_version_id=read)

        # Assert
        assert project.get_network_record("baseline").version.version_id == info.version_id

    def test_a_network_saved_at_a_displaced_version_raises(self) -> None:
        # Arrange
        project = Project.create("acme")
        held = _network(name="baseline")
        read = project.save_network(held, title="v1").version_id
        project.get_network("baseline").save(title="displacing")

        # Act / Assert
        with pytest.raises(VersionConflictError):
            held.save(title="stale", expected_version_id=read)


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

    def test_the_old_name_is_gone(self) -> None:
        # Arrange
        project = Project.create("acme")

        # Act
        project.rename("zenith")

        # Assert
        with pytest.raises(ProjectNotFoundError):
            Project.get("acme")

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


class TestDelete:
    def test_a_deleted_project_is_gone(self) -> None:
        # Arrange
        project = Project.create("acme")

        # Act
        project.delete()

        # Assert
        with pytest.raises(ProjectNotFoundError):
            Project.get("acme")

    def test_a_project_holding_networks_refuses_it(self) -> None:
        # Arrange
        project = Project.create("acme")
        project.save_network(_network(name="baseline"), title="v1")

        # Act / Assert
        with pytest.raises(ProjectHasNetworksError):
            project.delete()

    def test_a_project_emptied_of_its_networks_deletes(self) -> None:
        # Arrange
        project = Project.create("acme")
        project.save_network(_network(name="baseline"), title="v1")
        project.delete_network("baseline")

        # Act
        project.delete()

        # Assert
        with pytest.raises(ProjectNotFoundError):
            Project.get("acme")

    def test_without_cascade_a_project_holding_networks_refuses_it_and_keeps_them(
        self,
    ) -> None:
        # Arrange
        project = Project.create("acme")
        project.save_network(_network(name="baseline"), title="v1")

        # Act
        with pytest.raises(ProjectHasNetworksError):
            project.delete(cascade=False)

        # Assert
        assert [record.key.name for record in project.list_network_records()] == ["baseline"]

    def test_with_cascade_its_networks_go_with_it(self) -> None:
        # Arrange
        project = Project.create("acme")
        project.save_network(_network(name="baseline"), title="v1")
        project.save_network(_network(name="peak"), title="v1")

        # Act
        project.delete(cascade=True)

        # Assert
        with pytest.raises(ProjectNotFoundError):
            Project.get("acme")
        assert Project.create("acme").list_network_records() == []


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

    def test_a_name_nothing_is_filed_under_raises(self) -> None:
        # Arrange
        project = Project.create("acme")

        # Act / Assert
        with pytest.raises(NetworkNotFoundError):
            project.delete_network("ghost")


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

    def test_an_abandoned_version_is_deleted(self, project: Project) -> None:
        # Arrange
        abandoned = self._find_version(project, "abandoned")

        # Act
        project.delete_network_version("baseline", abandoned)

        # Assert
        assert [info.title for info in project.list_versions("baseline")] == ["root", "current"]

    def test_the_current_version_is_refused(self, project: Project) -> None:
        # Arrange
        current = self._find_version(project, "current")

        # Act / Assert
        with pytest.raises(CurrentVersionCannotBeDeletedError):
            project.delete_network_version("baseline", current)

    def test_a_name_nothing_is_filed_under_raises(self, project: Project) -> None:
        with pytest.raises(NetworkNotFoundError):
            project.delete_network_version("ghost", VersionId("no-such-version"))


class TestList:
    def test_it_answers_every_project_as_a_project_after_the_reserved_one(self) -> None:
        # Arrange
        Project.create("zeta")
        Project.create("alpha")

        # Act
        found = Project.build_default_factory().list_projects()

        # Assert
        assert all(isinstance(project, Project) for project in found)
        assert [project.name for project in found] == ["", "alpha", "zeta"]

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

    def test_it_returns_every_project_by_name_after_the_reserved_one(self) -> None:
        # Arrange
        zeta = Project.create("zeta")
        alpha = Project.create("alpha")

        # Act
        found = Project.build_default_factory().list_project_records()

        # Assert
        assert all(isinstance(record, ProjectRecord) for record in found)
        assert [record.project.name for record in found] == ["", "alpha", "zeta"]
        assert [record.created_at for record in found[1:]] == [alpha.created_at, zeta.created_at]

    def test_the_classmethod_lists_over_the_shared_warehouse(self) -> None:
        # Arrange
        Project.create("acme")

        # Act
        found = Project.list_projects()

        # Assert
        assert [project.name for project in found] == ["", "acme"]


class TestTheReservedProject:
    def test_it_refuses_a_description(self) -> None:
        # Arrange
        project = Project.get("")

        # Act / Assert
        with pytest.raises(ReservedProjectError):
            project.update_description("mine now")

    def test_it_refuses_a_rename(self) -> None:
        # Arrange
        project = Project.get("")

        # Act / Assert
        with pytest.raises(ReservedProjectError):
            project.rename("mine now")

    def test_it_refuses_deletion(self) -> None:
        # Arrange
        project = Project.get("")

        # Act / Assert
        with pytest.raises(ReservedProjectError):
            project.delete()

    def test_it_is_reserved(self) -> None:
        # Act
        project = Project.get("")

        # Assert
        assert project.is_reserved

    def test_a_created_project_is_not_reserved(self) -> None:
        # Act
        project = Project.create("acme")

        # Assert
        assert not project.is_reserved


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
        project = Project.build_factory(get_warehouse(), staging_space).create("acme")
        get_warehouse().networks.add(_build_load_network(), "create network")

        # Act
        project.write_series(
            "baseline",
            {"loads": {"p_set": {"demand": [30.0, 20.0]}}},
            title="update series",
            staging_id="a-request",
        )

        # Assert
        assert store.written == [
            ObjectKey("upload/a-request/series.json"),
            ObjectKey("upload/a-request/series.parquet"),
        ]

    def test_a_change_naming_a_displaced_version_raises(self) -> None:
        # Arrange
        project = Project.create("acme")
        networks = get_warehouse().networks
        read = networks.add(_build_load_network(), "create network").version_id
        project.write_series(
            "baseline", {"loads": {"p_set": {"demand": [30.0, 20.0]}}}, title="displacing"
        )

        # Act / Assert
        with pytest.raises(VersionConflictError):
            project.write_series(
                "baseline",
                {"loads": {"p_set": {"demand": [10.0, 10.0]}}},
                title="stale",
                expected_version_id=read,
            )

    def test_a_change_naming_the_current_version_lands(self) -> None:
        # Arrange
        project = Project.create("acme")
        read = get_warehouse().networks.add(_build_load_network(), "create network").version_id

        # Act
        info = project.write_series(
            "baseline",
            {"loads": {"p_set": {"demand": [30.0, 20.0]}}},
            title="guarded",
            expected_version_id=read,
        )

        # Assert
        assert project.get_network_record("baseline").version.version_id == info.version_id
