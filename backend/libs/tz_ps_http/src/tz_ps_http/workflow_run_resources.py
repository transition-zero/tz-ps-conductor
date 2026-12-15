"""The wire form of a workflow run record, built in one place because two route modules
answer it: the reads in `routes.py` and the start in `workflow_routes.py`."""

from __future__ import annotations

from tz_ps_datawarehouse import ProjectNotFoundError
from tz_ps_models import WorkflowRunRecord
from tz_ps_models.project import serialize_project_name
from tz_ps_workflow import ProjectWorkflows

from tz_ps_http import schemas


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
