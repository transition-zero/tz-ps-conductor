"""Run against each adapter through the `projects` fixture, so both agree on what a
ProjectWarehouse answers."""

from __future__ import annotations

import time

import pytest
from tz_ps_datawarehouse import ProjectNotFoundError, ProjectWarehouse, ReservedProjectError
from tz_ps_models import ProjectModel


def test_create_answers_a_record_whose_stamps_are_equal(projects: ProjectWarehouse) -> None:
    # Act
    record = projects.create(ProjectModel(name="acme", description="2030 pathways"))

    # Assert
    assert record.project == ProjectModel(name="acme", description="2030 pathways")
    assert record.created_at == record.updated_at


def test_update_moves_updated_at_and_not_created_at(projects: ProjectWarehouse) -> None:
    # Arrange
    created = projects.create(ProjectModel(name="acme"))
    time.sleep(1.1)  # git dates a commit to the whole second

    # Act
    updated = projects.update(ProjectModel(name="acme", description="2035 pathways"))

    # Assert
    assert updated.created_at == created.created_at
    assert updated.updated_at > created.updated_at
    assert updated.project.description == "2035 pathways"


def test_get_reads_back_the_record_create_answered(projects: ProjectWarehouse) -> None:
    # Arrange
    created = projects.create(ProjectModel(name="acme", description="2030 pathways"))

    # Act
    found = projects.get("acme")

    # Assert
    assert found.project == created.project
    assert found.created_at == created.created_at


def test_get_of_an_absent_name_raises(projects: ProjectWarehouse) -> None:
    # Act / Assert
    with pytest.raises(ProjectNotFoundError):
        projects.get("ghost")


def test_list_answers_records_sorted_by_name(projects: ProjectWarehouse) -> None:
    # Arrange
    zeta = projects.create(ProjectModel(name="zeta"))
    alpha = projects.create(ProjectModel(name="alpha"))

    # Act
    found = [record for record in projects.list() if record.project.name]

    # Assert
    assert [record.project.name for record in found] == ["alpha", "zeta"]
    assert [record.created_at for record in found] == [alpha.created_at, zeta.created_at]


def test_an_untouched_warehouse_lists_the_reserved_project(projects: ProjectWarehouse) -> None:
    # Act
    found = projects.list()

    # Assert
    assert [record.project.name for record in found] == [""]


def test_list_sorts_the_reserved_project_first(projects: ProjectWarehouse) -> None:
    # Arrange
    projects.create(ProjectModel(name="acme"))

    # Act
    found = projects.list()

    # Assert
    assert [record.project.name for record in found] == ["", "acme"]


def test_the_listed_reserved_project_is_the_record_get_answers(
    projects: ProjectWarehouse,
) -> None:
    # Arrange
    listed = projects.list()

    # Act
    found = projects.get("")

    # Assert
    assert listed == [found]


def test_creating_the_reserved_project_is_refused(projects: ProjectWarehouse) -> None:
    # Act / Assert
    with pytest.raises(ReservedProjectError):
        projects.create(ProjectModel(name="", description="mine now"))


def test_updating_the_reserved_project_is_refused(projects: ProjectWarehouse) -> None:
    # Arrange
    projects.get("")

    # Act / Assert
    with pytest.raises(ReservedProjectError):
        projects.update(ProjectModel(name="", description="mine now"))


def test_deleting_the_reserved_project_is_refused_and_leaves_it(
    projects: ProjectWarehouse,
) -> None:
    # Arrange
    projects.get("")

    # Act
    with pytest.raises(ReservedProjectError):
        projects.delete("")

    # Assert
    assert projects.get("").project.name == ""
