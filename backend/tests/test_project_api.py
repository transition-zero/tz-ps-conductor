"""Tests for Project.list_versions."""

from __future__ import annotations

from tz_ps_composer.project import Project


def test_list_versions_narrows_to_what_a_solve_wrote(solved_project: Project) -> None:
    # Arrange
    every = solved_project.list_versions("baseline")

    # Act
    authored = solved_project.list_versions("baseline", solved=True)

    # Assert
    assert len(every) > len(authored)
    assert all(each.authoring_run_id is not None for each in authored)
