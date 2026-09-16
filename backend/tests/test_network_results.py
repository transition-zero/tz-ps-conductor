"""Tests for Network.get_results/has_results/list_versions/get_latest: the version a
Network holds answers for itself, not for the network by name."""

from __future__ import annotations

import pytest

from tz_ps_composer import NetworkNotSolvedError
from tz_ps_composer.network import Network
from tz_ps_composer.project import Project


def test_results_are_the_solve_of_the_version_held(solved_project: Project) -> None:
    # Arrange
    saved = solved_project.list_versions("baseline", solved=False)[-1]
    held = solved_project.load_network("baseline", version_id=saved.version_id)

    # Act
    results = held.get_results()

    # Assert
    assert results.version_info is not None
    assert results.version_info.parent_version_id == held.version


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
    project = Project.create("acme")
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
    latest = held.get_latest()

    # Assert
    assert latest.version != held.version
    assert latest.version_info is not None
    assert latest.version_info.authoring_run_id is not None
