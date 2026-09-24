"""Tests for Network.get_results/has_results/list_versions/get_current_network: the version a
Network holds answers for itself, not for the network by name."""

from __future__ import annotations

import pytest
from tz_ps_datawarehouse import ProjectNotFoundError

from tests.conftest import TwiceSolvedNetwork
from tz_ps_composer import NetworkNotSolvedError
from tz_ps_composer.network import Network
from tz_ps_composer.project import Project


def test_results_are_the_solve_of_the_version_held(
    twice_solved_project: TwiceSolvedNetwork,
) -> None:
    """Two solves, so answering for the network rather than for the version held is a
    different version: the held one was solved first, and a later solve came after."""
    # Arrange
    held = twice_solved_project.project.load_network(
        "baseline", version_id=twice_solved_project.v1.version_id
    )

    # Act
    results = held.get_results()

    # Assert
    assert results.version_info is not None
    assert results.version_info.version_id == twice_solved_project.v2.version_id


def test_a_loaded_network_is_its_own_results_once_the_solve_advanced_current(
    solved_project: Project,
) -> None:
    # Arrange
    loaded = solved_project.load_network("baseline")

    # Act / Assert
    assert loaded.version_info is not None
    assert loaded.version_info.authoring_run_id is not None
    assert loaded.get_results().version == loaded.version


def test_results_are_refused_once_the_input_has_moved(solved_project: Project) -> None:
    # Arrange
    edited = solved_project.load_network("baseline")
    edited.timesteps = ("a", "b")
    edited.save(title="an edit after the solve")

    # Act / Assert
    assert not edited.has_results()
    with pytest.raises(NetworkNotSolvedError):
        edited.get_results()
    # the network still has results; this version does not
    assert solved_project.has_results("baseline")


def test_an_unsaved_network_has_no_results() -> None:
    # Arrange
    project = Project.create_project("acme")
    network = Network("baseline", "acme-fw")
    network.project = project

    # Act / Assert
    assert not network.has_results()
    with pytest.raises(NetworkNotSolvedError, match="never been saved"):
        network.get_results()


def test_get_latest_follows_the_solve_forward(solved_project: Project) -> None:
    # Arrange
    saved = solved_project.list_versions("baseline", solved=False)[-1]
    held = solved_project.load_network("baseline", version_id=saved.version_id)

    # Act
    latest = held.get_current_network()

    # Assert
    assert latest.version != held.version
    assert latest.version_info is not None
    assert latest.version_info.authoring_run_id is not None


def test_an_unsaved_network_answers_before_its_project_is_resolved() -> None:
    # Arrange
    network = Network("baseline", "acme-fw")
    network.project_name = "never-created"

    # Act / Assert
    assert not network.has_results()
    with pytest.raises(NetworkNotSolvedError, match="never been saved"):
        network.get_results()


def test_a_saved_network_renamed_to_an_unknown_project_refuses_both_ways(
    solved_project: Project,
) -> None:
    # Arrange
    loaded = solved_project.load_network("baseline")
    loaded.project_name = "never-created"

    # Act / Assert
    with pytest.raises(ProjectNotFoundError):
        loaded.has_results()
    with pytest.raises(ProjectNotFoundError):
        loaded.get_results()
