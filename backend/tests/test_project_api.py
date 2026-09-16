"""Tests for Project.list_versions, get_results/has_results, and the version a loaded
Network remembers."""

from __future__ import annotations

import pytest
from tz_ps_models import NetworkModel, NetworkStatus, RunAttempt, VersionId

from tests.conftest import TwiceSolvedNetwork
from tz_ps_composer.dependencies import get_warehouse
from tz_ps_composer.errors import NetworkNotSolvedError
from tz_ps_composer.network import Network
from tz_ps_composer.project import Project


def test_list_versions_narrows_to_what_a_solve_wrote(solved_project: Project) -> None:
    # Arrange
    every = solved_project.list_versions("baseline")

    # Act
    authored = solved_project.list_versions("baseline", solved=True)

    # Assert
    assert len(every) > len(authored)
    assert all(each.authoring_run_id is not None for each in authored)


def test_a_loaded_network_knows_the_version_it_was_read_at() -> None:
    # Arrange
    project = Project.create("acme")
    saved = project.save_network(Network("baseline", "acme-fw"), title="first")

    # Act
    loaded = project.load_network("baseline")

    # Assert
    assert loaded.version == saved.version_id
    assert loaded.version_info is not None
    assert loaded.version_info.title == "first"
    assert loaded.version_info.authoring_run_id is None


def test_get_results_answers_the_latest_successful_solve(
    twice_solved_project: TwiceSolvedNetwork,
) -> None:
    """Two successful solves, so "the latest" is a property the answer can fail: the
    fixture's earlier solve is SUCCEEDED and run-authored too."""
    # Act
    results = twice_solved_project.project.get_results("baseline")

    # Assert
    assert results.version_info is not None
    assert results.version_info.status is NetworkStatus.SUCCEEDED
    assert results.version_info.version_id == twice_solved_project.v4.version_id


def test_get_results_finds_the_solve_of_a_named_input(
    twice_solved_project: TwiceSolvedNetwork,
) -> None:
    # Act
    results = twice_solved_project.project.get_results(
        "baseline", parent_version_id=twice_solved_project.v1.version_id
    )

    # Assert
    assert results.version_info is not None
    assert results.version_info.version_id == twice_solved_project.v2.version_id


def test_get_results_finds_what_one_run_wrote(twice_solved_project: TwiceSolvedNetwork) -> None:
    # Act
    results = twice_solved_project.project.get_results("baseline", run_id="run-1")

    # Assert
    assert results.version_info is not None
    assert results.version_info.version_id == twice_solved_project.v2.version_id


def test_get_results_raises_when_nothing_was_solved(solved_project: Project) -> None:
    # Arrange
    solved_project.save_network(Network("unsolved", "acme-fw"), title="first")

    # Act / Assert
    with pytest.raises(NetworkNotSolvedError):
        solved_project.get_results("unsolved")


def test_the_refusal_reports_the_newest_version_not_the_current_one(
    solved_project: Project,
) -> None:
    """A failed solve authors a version and leaves current where it was, so the two part
    company exactly where the refusal has something to say."""
    # Arrange
    saved = solved_project.save_network(Network("attempted", "acme-fw"), title="first")
    failed = NetworkModel(
        project_name=solved_project.name,
        name="attempted",
        framework_name="acme-fw",
        status=NetworkStatus.FAILED,
    )
    get_warehouse().networks.update(
        failed,
        "results of run-9",
        parent_version_id=saved.version_id,
        authored_by=RunAttempt(run_id="run-9", attempt_id="job-9"),
    )

    # Act / Assert
    with pytest.raises(NetworkNotSolvedError, match="status failed"):
        solved_project.get_results("attempted")


def test_get_results_addressing_a_saved_version_names_the_remedy(
    solved_project: Project,
) -> None:
    # Arrange
    saved = solved_project.save_network(Network("unsolved", "acme-fw"), title="first")

    # Act / Assert
    with pytest.raises(NetworkNotSolvedError, match="parent_version_id"):
        solved_project.get_results("unsolved", version_id=saved.version_id)


def test_get_results_refuses_addressing_and_searching_at_once(solved_project: Project) -> None:
    # Act / Assert
    with pytest.raises(ValueError, match="addresses one version"):
        solved_project.get_results("baseline", version_id=VersionId("x"), run_id="run-1")


def test_has_results_is_the_question_form(solved_project: Project) -> None:
    # Arrange
    solved_project.save_network(Network("unsolved", "acme-fw"), title="first")

    # Act / Assert
    assert solved_project.has_results("baseline")
    assert not solved_project.has_results("unsolved")
    assert not solved_project.has_results("never-stored")
