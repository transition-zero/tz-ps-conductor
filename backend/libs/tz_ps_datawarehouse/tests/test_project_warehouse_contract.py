"""What every ProjectWarehouse must do, run against each adapter.

The per-adapter modules cover what only that adapter can do. What belongs here is
anything both have to agree on, so neither drifts.
"""

from __future__ import annotations

import time

import pytest
from tz_ps_datawarehouse import (
    ProjectNotFoundError,
    ProjectWarehouse,
    ReservedProjectError,
)
from tz_ps_models import ProjectModel


def test_create_stamps_both_times(projects: ProjectWarehouse) -> None:
    # Arrange / Act
    record = projects.create(ProjectModel(name="acme", description="2030 pathways"))

    # Assert
    assert record.project.name == "acme"
    assert record.created_at == record.updated_at


def test_update_moves_only_the_updated_stamp(projects: ProjectWarehouse) -> None:
    # Arrange
    created = projects.create(ProjectModel(name="acme"))
    time.sleep(1.1)  # git dates a commit to the whole second

    # Act
    updated = projects.update(ProjectModel(name="acme", description="2035 pathways"))

    # Assert
    assert updated.created_at == created.created_at
    assert updated.updated_at > created.updated_at
    assert updated.project.description == "2035 pathways"


def test_get_reads_back_the_record(projects: ProjectWarehouse) -> None:
    # Arrange
    created = projects.create(ProjectModel(name="acme", description="2030 pathways"))

    # Act
    found = projects.get("acme")

    # Assert
    assert found.project == created.project
    assert found.created_at == created.created_at


def test_get_raises_for_an_absent_project(projects: ProjectWarehouse) -> None:
    # Arrange / Act / Assert
    with pytest.raises(ProjectNotFoundError):
        projects.get("nope")


def test_list_returns_records_sorted_by_name(projects: ProjectWarehouse) -> None:
    # Arrange
    zeta = projects.create(ProjectModel(name="zeta"))
    alpha = projects.create(ProjectModel(name="alpha"))

    # Act
    found = [each for each in projects.list() if each.project.name]

    # Assert
    assert [each.project.name for each in found] == ["alpha", "zeta"]
    assert [each.created_at for each in found] == [alpha.created_at, zeta.created_at]


def test_list_reports_the_reserved_project_on_an_untouched_warehouse(
    projects: ProjectWarehouse,
) -> None:
    # Arrange
    projects.create(ProjectModel(name="acme"))

    # Act
    found = projects.list()

    # Assert
    assert [each.project.name for each in found] == ["", "acme"]


def test_the_reserved_project_listed_is_the_one_the_item_read_answers_with(
    projects: ProjectWarehouse,
) -> None:
    # Arrange
    listed = next(each for each in projects.list() if each.project.name == "")

    # Act
    read = projects.get("")

    # Assert
    assert listed.created_at == read.created_at


def test_the_reserved_project_refuses_creation(projects: ProjectWarehouse) -> None:
    # Arrange / Act / Assert
    with pytest.raises(ReservedProjectError):
        projects.create(ProjectModel(name="", description="mine now"))


def test_the_reserved_project_refuses_update(projects: ProjectWarehouse) -> None:
    # Arrange
    projects.get("")

    # Act / Assert
    with pytest.raises(ReservedProjectError):
        projects.update(ProjectModel(name="", description="mine now"))


def test_the_reserved_project_refuses_deletion(projects: ProjectWarehouse) -> None:
    # Arrange
    projects.get("")

    # Act / Assert
    with pytest.raises(ReservedProjectError):
        projects.delete("")


def test_the_reserved_project_survives_a_refused_delete(projects: ProjectWarehouse) -> None:
    # Arrange
    projects.get("")

    # Act
    with pytest.raises(ReservedProjectError):
        projects.delete("")

    # Assert
    assert projects.get("").project.name == ""
