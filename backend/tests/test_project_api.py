"""Tests for Project.list_versions and the version a loaded Network remembers."""

from __future__ import annotations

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
