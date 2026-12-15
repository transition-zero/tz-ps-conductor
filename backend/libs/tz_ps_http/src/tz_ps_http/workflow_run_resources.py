"""The wire form of a workflow run record, its steps and its nodes, built in one place
because the routes and the MCP tools answer them."""

from __future__ import annotations

from collections.abc import Callable, Iterator
from contextlib import contextmanager
from typing import Final

from tz_ps_datawarehouse import ProjectNotFoundError, WorkflowRunStore
from tz_ps_models import StepRecord, WorkflowRunRecord
from tz_ps_models.project import serialize_project_name
from tz_ps_ports import ObjectStore
from tz_ps_workflow import (
    NotGeneratedCodeError,
    ProjectWorkflows,
    StepPackageBrokenError,
    StoredModuleChangedError,
    StoredModuleNotFoundError,
)
from tz_ps_workflow.graph import (
    NodeState,
    PassState,
    build_recording_row_finder,
    list_node_statuses,
    list_pass_statuses,
    read_run_graph,
)

from tz_ps_http import schemas
from tz_ps_http.errors import UnconvertibleGraphError, WorkflowRunUnreadableError

_UNREADABLE_RUN_ERRORS: Final = (
    StoredModuleNotFoundError,
    StoredModuleChangedError,
    NotGeneratedCodeError,
    StepPackageBrokenError,
    UnconvertibleGraphError,
)


@contextmanager
def validate_readable_run() -> Iterator[None]:
    try:
        yield
    except _UNREADABLE_RUN_ERRORS as error:
        raise WorkflowRunUnreadableError(str(error)) from error


def serialize_run_project(record: WorkflowRunRecord) -> str | None:
    project = record.request.project
    return None if project is None else serialize_project_name(project)


def read_run_workflow_name(record: WorkflowRunRecord) -> str | None:
    """The name the run reads under: the name its stored workflow has now, else the one it
    recorded."""
    request = record.request
    project, name, version_id = (
        request.project,
        request.workflow_name,
        request.workflow_version_id,
    )
    if project is None or name is None or version_id is None:
        return name
    try:
        return ProjectWorkflows.get(project).read_name_of_version(version_id, name)
    except ProjectNotFoundError:
        return name


def build_workflow_run_resource(
    record: WorkflowRunRecord, workflow_name: str | None
) -> schemas.WorkflowRun:
    return schemas.WorkflowRun(
        id=record.run_id,
        name=workflow_name,
        project=serialize_run_project(record),
        workflow_version_id=record.request.workflow_version_id,
        status=record.status,
        note=record.state.note,
        is_cancel_requested=record.is_cancel_requested,
        submitted_at=record.created_at,
        started_at=record.started_at,
        finished_at=record.finished_at,
    )


def read_workflow_run_nodes(
    record: WorkflowRunRecord,
    read_steps: Callable[[], list[StepRecord]],
    store: WorkflowRunStore,
    object_store: ObjectStore,
) -> schemas.WorkflowRunNodes:
    """``record`` is read before the steps, because the engine writes a run's last steps
    before its end."""
    with validate_readable_run():
        graph = read_run_graph(record, object_store)
    steps = read_steps()
    find_recording_row = build_recording_row_finder(record, lambda: steps, store)
    return schemas.WorkflowRunNodes(
        status=record.status,
        nodes=[
            _build_workflow_run_node(node)
            for node in list_node_statuses(graph, steps, record.status, find_recording_row)
        ],
        passes=[
            _build_workflow_run_pass(loop_pass)
            for loop_pass in list_pass_statuses(graph, steps, record.status, find_recording_row)
        ],
    )


def build_workflow_run_step(step: StepRecord) -> schemas.WorkflowRunStep:
    return schemas.WorkflowRunStep(
        step_key=step.step_key,
        status=step.status,
        started_at=step.started_at,
        finished_at=step.finished_at,
        detail=step.reason,
        item=step.item,
        reused_from_run_id=step.reused_from_run_id,
    )


def _build_workflow_run_node(node: NodeState) -> schemas.WorkflowRunNode:
    return schemas.WorkflowRunNode(
        step_key=node.step_key,
        step_id=node.step_id,
        passes=list(node.passes),
        status=node.status,
        detail=node.detail,
    )


def _build_workflow_run_pass(loop_pass: PassState) -> schemas.WorkflowRunPass:
    return schemas.WorkflowRunPass(
        loop_key=loop_pass.loop_key,
        passes=list(loop_pass.passes),
        status=loop_pass.status,
        detail=loop_pass.detail,
        item=loop_pass.item,
    )
