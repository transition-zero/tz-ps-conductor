"""A project delete on a file-backed root, where one workflow's document can be corrupt on
disk. Both adapters count and remove the workflows by path, so an unreadable document
cannot make its project impossible to delete."""

from __future__ import annotations

from collections.abc import Callable
from functools import partial
from pathlib import Path
from typing import NamedTuple

import pytest
from tz_ps_datawarehouse import (
    ProjectHasWorkflowsError,
    ProjectNotFoundError,
    ProjectWarehouse,
    WorkflowWarehouse,
)
from tz_ps_datawarehouse.adapters.outbound.git_document_store._paths import (
    build_workflow_record_path,
)
from tz_ps_datawarehouse.adapters.outbound.git_document_store._project_gate import has_json_project
from tz_ps_datawarehouse.adapters.outbound.git_document_store.git_json_network_warehouse import (
    GitJsonNetworkWarehouse,
)
from tz_ps_datawarehouse.adapters.outbound.git_document_store.git_json_project_warehouse import (
    GitJsonProjectWarehouse,
)
from tz_ps_datawarehouse.adapters.outbound.git_document_store.git_json_workflow_warehouse import (
    GitJsonWorkflowWarehouse,
)
from tz_ps_datawarehouse.adapters.outbound.git_document_store.json_network_warehouse import (
    JsonNetworkWarehouse,
)
from tz_ps_datawarehouse.adapters.outbound.git_document_store.json_project_warehouse import (
    JsonProjectWarehouse,
)
from tz_ps_datawarehouse.adapters.outbound.git_document_store.json_workflow_warehouse import (
    JsonWorkflowWarehouse,
)
from tz_ps_models import ProjectModel, WorkflowKey, WorkflowSave

_PROJECT = "Demo"
_KEY = WorkflowKey(_PROJECT, "raise-gas")


class _Stack(NamedTuple):
    projects: ProjectWarehouse
    workflows: WorkflowWarehouse


def _build_json_stack(root: Path) -> _Stack:
    networks = JsonNetworkWarehouse(root)
    workflows = JsonWorkflowWarehouse(
        root, partial(has_json_project, root), networks.rename_every_pending_project
    )
    return _Stack(JsonProjectWarehouse(root, networks, workflows), workflows)


def _build_git_stack(root: Path) -> _Stack:
    networks = GitJsonNetworkWarehouse(root)
    workflows = GitJsonWorkflowWarehouse(
        root, partial(has_json_project, root), networks.rename_every_pending_project
    )
    return _Stack(GitJsonProjectWarehouse(root, networks, workflows), workflows)


@pytest.fixture(params=[_build_json_stack, _build_git_stack], ids=["json", "git"])
def stack(request: pytest.FixtureRequest, tmp_path: Path) -> _Stack:
    build: Callable[[Path], _Stack] = request.param
    built = build(tmp_path)
    built.projects.create(ProjectModel(name=_PROJECT))
    return built


@pytest.fixture()
def corrupt_workflow(tmp_path: Path, stack: _Stack) -> None:
    stack.workflows.add(WorkflowSave(key=_KEY, code="# first\n", title="First"))
    build_workflow_record_path(tmp_path, *_KEY).write_text("{not json", encoding="utf-8")


@pytest.mark.usefixtures("corrupt_workflow")
def test_a_cascade_deletes_a_project_whose_workflow_document_is_corrupt(
    tmp_path: Path, stack: _Stack
) -> None:
    """A cascade that read each document would raise before it removed anything, and no
    route deletes one workflow, so the only way out would be to edit the disk."""
    stack.projects.delete(_PROJECT, cascade=True)

    assert stack.projects.exists(_PROJECT) is False
    assert build_workflow_record_path(tmp_path, *_KEY).exists() is False


@pytest.mark.usefixtures("corrupt_workflow")
def test_a_delete_without_cascade_refuses_a_project_whose_workflow_document_is_corrupt(
    stack: _Stack,
) -> None:
    """The refusal counts the workflows by path, so the project that holds an unreadable
    one still reports what the caller has to remove."""
    with pytest.raises(ProjectHasWorkflowsError):
        stack.projects.delete(_PROJECT)

    assert stack.projects.exists(_PROJECT) is True


def test_a_cascade_of_a_project_whose_workflow_is_readable_still_removes_it(
    tmp_path: Path, stack: _Stack
) -> None:
    stack.workflows.add(WorkflowSave(key=_KEY, code="# first\n", title="First"))

    stack.projects.delete(_PROJECT, cascade=True)

    assert build_workflow_record_path(tmp_path, *_KEY).exists() is False
    with pytest.raises(ProjectNotFoundError):
        stack.projects.get(_PROJECT)
