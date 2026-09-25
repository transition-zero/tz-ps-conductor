"""Tests for Project: create/get/list_networks/load_network/save_network."""

from __future__ import annotations

import time

import pytest
from tz_ps_datawarehouse import (
    NetworkAlreadyExistsError,
    ProjectHasNetworksError,
    ProjectNotFoundError,
    ReservedProjectError,
)
from tz_ps_models import NetworkKey

from tz_ps_composer.dependencies import get_warehouse
from tz_ps_composer.errors import ProjectMismatchError
from tz_ps_composer.network import Network
from tz_ps_composer.project import Project


def _network(name: str = "baseline", project: str = "") -> Network:
    network = Network(name=name, framework="acme-fw")
    network.project_name = project
    return network


class TestCreate:
    def test_create_persists_and_is_gettable(self) -> None:
        Project.create_project("acme", description="Acme's networks")
        assert Project.get_project("acme").description == "Acme's networks"

    def test_create_returns_a_project(self) -> None:
        project = Project.create_project("acme")
        assert project.name == "acme"


class TestGet:
    def test_get_unknown_raises(self) -> None:
        with pytest.raises(ProjectNotFoundError):
            Project.get_project("ghost")


class TestListNetworks:
    def test_empty_project_has_no_networks(self) -> None:
        Project.create_project("acme")
        assert Project.get_project("acme").list_networks() == []

    def test_lists_saved_networks(self) -> None:
        project = Project.create_project("acme")
        project.save_network(_network(name="baseline"), title="Initial version")
        assert project.list_networks() == [NetworkKey(project="acme", name="baseline")]


class TestLoadNetwork:
    def test_loads_the_latest_version_and_stamps_the_version_id(self) -> None:
        project = Project.create_project("acme")
        network = _network(name="baseline")
        info = project.save_network(network, title="v1")
        loaded = project.load_network("baseline")
        assert loaded == network
        assert loaded.version == info.version_id
        assert loaded.project_name == "acme"

    def test_loads_a_specific_version(self) -> None:
        project = Project.create_project("acme")
        info = project.save_network(_network(name="baseline"), title="v1")
        loaded = project.load_network("baseline", version_id=info.version_id)
        assert loaded.version == info.version_id

    def test_a_loaded_network_can_be_saved_again_as_an_update(self) -> None:
        project = Project.create_project("acme")
        project.save_network(_network(name="baseline"), title="v1")
        loaded = project.load_network("baseline")
        second_info = project.save_network(loaded, title="v2")
        assert second_info.version_number == 2


class TestSaveNetwork:
    def test_first_save_creates_the_network(self) -> None:
        project = Project.create_project("acme")
        network = _network(name="baseline")
        info = project.save_network(network, title="Initial version")
        assert info.version_number == 1
        assert network.version == info.version_id

    def test_second_save_updates_the_existing_network(self) -> None:
        project = Project.create_project("acme")
        network = _network(name="baseline")
        project.save_network(network, title="v1")
        info = project.save_network(network, title="v2")
        assert info.version_number == 2

    def test_saving_a_network_with_no_project_set_stamps_it(self) -> None:
        project = Project.create_project("acme")
        network = _network(name="baseline", project="")
        project.save_network(network, title="v1")
        assert network.project_name == "acme"

    def test_saving_a_network_belonging_to_a_different_project_raises(self) -> None:
        Project.create_project("acme")
        other = Project.create_project("other")
        network = _network(name="baseline", project="acme")
        with pytest.raises(ProjectMismatchError, match="not 'other'"):
            other.save_network(network, title="v1")

    def test_saving_a_duplicate_new_network_raises(self) -> None:
        project = Project.create_project("acme")
        project.save_network(_network(name="baseline"), title="v1")
        with pytest.raises(NetworkAlreadyExistsError):
            project.save_network(_network(name="baseline"), title="v1 again")

    def test_a_failed_save_does_not_leave_project_name_stamped(self) -> None:
        # save_network must stamp network.project_name before calling the
        # warehouse (it decides where to file the network), but if that
        # call fails the stamp should be reverted - the caller's Network
        # shouldn't be left mutated by a save that didn't happen.
        project = Project.create_project("acme")
        project.save_network(_network(name="baseline"), title="v1")

        duplicate = _network(name="baseline", project="")
        with pytest.raises(NetworkAlreadyExistsError):
            project.save_network(duplicate, title="v1 again")
        assert duplicate.project_name == ""

    def test_a_failed_save_leaves_an_explicit_project_name_untouched(self) -> None:
        # When the network already names this project explicitly (nothing
        # to stamp), a failed save must not touch project_name at all.
        project = Project.create_project("acme")
        project.save_network(_network(name="baseline"), title="v1")

        duplicate = _network(name="baseline", project="acme")
        with pytest.raises(NetworkAlreadyExistsError):
            project.save_network(duplicate, title="v1 again")
        assert duplicate.project_name == "acme"


class TestStamps:
    def test_a_new_project_reports_equal_stamps(self) -> None:
        # Act
        project = Project.create_project("acme")

        # Assert
        assert project.created_at == project.updated_at


class TestUpdateDescription:
    def test_it_changes_the_description_and_keeps_created_at(self) -> None:
        # Arrange
        project = Project.create_project("acme")
        created_at = project.created_at
        time.sleep(1.1)  # git dates a commit to the whole second

        # Act
        project.update_description("2035 pathways")

        # Assert
        assert project.description == "2035 pathways"
        assert project.created_at == created_at
        assert project.updated_at > created_at
        assert Project.get_project("acme").description == "2035 pathways"


class TestDelete:
    def test_a_deleted_project_is_gone(self) -> None:
        # Arrange
        project = Project.create_project("acme")

        # Act
        project.delete()

        # Assert
        with pytest.raises(ProjectNotFoundError):
            Project.get_project("acme")

    def test_a_project_holding_networks_refuses_it(self) -> None:
        # Arrange
        project = Project.create_project("acme")
        project.save_network(_network(name="baseline"), title="v1")

        # Act / Assert
        with pytest.raises(ProjectHasNetworksError):
            project.delete()


class TestList:
    def test_it_returns_every_project_by_name_after_the_reserved_one(self) -> None:
        # Arrange
        Project.create_project("zeta")
        Project.create_project("alpha")

        # Act
        found = Project.build_factory(get_warehouse()).list_projects()

        # Assert
        assert [record.project.name for record in found] == ["", "alpha", "zeta"]


class TestTheReservedProject:
    def test_it_refuses_a_description(self) -> None:
        # Arrange
        project = Project.get_project("")

        # Act / Assert
        with pytest.raises(ReservedProjectError):
            project.update_description("mine now")

    def test_it_refuses_deletion(self) -> None:
        # Arrange
        project = Project.get_project("")

        # Act / Assert
        with pytest.raises(ReservedProjectError):
            project.delete()
