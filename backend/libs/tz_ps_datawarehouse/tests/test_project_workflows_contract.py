"""A project's workflows are content of the project: a rename moves them, and a delete
refuses or removes them. Runs against each adapter through the `projects` and `workflows`
fixtures."""

from __future__ import annotations

from collections.abc import Callable

import pytest
from tz_ps_datawarehouse import (
    ProjectHasWorkflowsError,
    ProjectWarehouse,
    WorkflowNotFoundError,
    WorkflowWarehouse,
)
from tz_ps_models import ProjectModel, VersionId, WorkflowKey, WorkflowSave
from tz_ps_models.errors import NulCharacterError

_PROJECT = "Demo"
_RENAMED = "Renamed"
_KEY = WorkflowKey(_PROJECT, "raise-gas")


@pytest.fixture(autouse=True)
def _project_exists(projects: ProjectWarehouse) -> None:
    projects.create(ProjectModel(name=_PROJECT))


@pytest.fixture()
def saved_twice(workflows: WorkflowWarehouse) -> Callable[[], list[str]]:
    def save() -> list[str]:
        first = workflows.add(WorkflowSave(key=_KEY, code="# first\n", title="First"))
        second = workflows.save(
            WorkflowSave(key=_KEY, code="# second\n", title="Second"),
            expected_version_id=first.version.version_id,
        )
        return [first.version.version_id, second.version.version_id]

    return save


def test_a_rename_moves_each_workflow_and_keeps_every_version_id(
    projects: ProjectWarehouse,
    workflows: WorkflowWarehouse,
    saved_twice: Callable[[], list[str]],
) -> None:
    held = saved_twice()

    projects.rename(_PROJECT, _RENAMED)

    moved = WorkflowKey(_RENAMED, "raise-gas")
    assert [version.version_id for version in workflows.list_versions(moved)] == held
    assert workflows.get(moved).version.title == "Second"
    assert workflows.exists(_KEY) is False


def test_a_rename_takes_the_code_of_every_version_to_the_new_project(
    projects: ProjectWarehouse,
    workflows: WorkflowWarehouse,
    saved_twice: Callable[[], list[str]],
) -> None:
    """The move takes each version, and each version names its own module, so a read of
    any of them must answer under the new project."""
    held = saved_twice()

    projects.rename(_PROJECT, _RENAMED)

    moved = WorkflowKey(_RENAMED, "raise-gas")
    assert workflows.read_code(moved) == "# second\n"
    assert workflows.read_code(moved, version_id=VersionId(held[0])) == "# first\n"


def test_a_renamed_workflow_is_listed_under_its_new_project(
    projects: ProjectWarehouse,
    workflows: WorkflowWarehouse,
    saved_twice: Callable[[], list[str]],
) -> None:
    saved_twice()

    projects.rename(_PROJECT, _RENAMED)

    assert [record.key for record in workflows.list(_RENAMED)] == [
        WorkflowKey(_RENAMED, "raise-gas")
    ]
    assert list(workflows.list(_PROJECT)) == []


def test_a_delete_without_cascade_refuses_a_project_that_has_workflows(
    projects: ProjectWarehouse,
    workflows: WorkflowWarehouse,
    saved_twice: Callable[[], list[str]],
) -> None:
    saved_twice()

    with pytest.raises(ProjectHasWorkflowsError):
        projects.delete(_PROJECT)

    assert projects.exists(_PROJECT) is True
    assert workflows.exists(_KEY) is True


def test_a_cascade_deletes_the_workflows_of_the_project(
    projects: ProjectWarehouse,
    workflows: WorkflowWarehouse,
    saved_twice: Callable[[], list[str]],
) -> None:
    saved_twice()

    projects.delete(_PROJECT, cascade=True)

    assert projects.exists(_PROJECT) is False
    with pytest.raises(WorkflowNotFoundError):
        workflows.list_versions(_KEY)


def test_a_delete_of_a_project_with_no_workflow_is_unchanged(
    projects: ProjectWarehouse,
) -> None:
    projects.delete(_PROJECT)

    assert projects.exists(_PROJECT) is False


def test_a_rename_to_a_name_holding_the_nul_character_is_refused_by_this_package(
    workflows: WorkflowWarehouse, saved_twice: Callable[[], list[str]]
) -> None:
    """No stored text holds NUL, and PostgreSQL refuses it in the statement, so without the
    check the caller sees the driver's error rather than this package's."""
    versions = saved_twice()

    with pytest.raises(NulCharacterError):
        workflows.rename(_KEY, "bad\x00name", expected_version_id=VersionId(versions[-1]))

    assert workflows.exists(_KEY)
