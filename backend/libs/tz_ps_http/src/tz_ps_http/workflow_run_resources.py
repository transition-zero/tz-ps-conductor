"""The wire form of a workflow run record, built in one place because two route modules
answer it: the reads in `routes.py` and the start in `workflow_routes.py`."""

from __future__ import annotations

from tz_ps_models import RunRetention, WorkflowRunRecord
from tz_ps_models.project import serialize_project_name

from tz_ps_http import schemas


def serialize_run_project(record: WorkflowRunRecord) -> str | None:
    project = record.request.project
    return None if project is None else serialize_project_name(project)


def build_workflow_run_resource(
    record: WorkflowRunRecord, retention: RunRetention
) -> schemas.WorkflowRun:
    return schemas.WorkflowRun(
        id=record.run_id,
        name=record.request.workflow_name,
        project=serialize_run_project(record),
        workflow_version_id=record.request.workflow_version_id,
        status=record.status,
        note=record.state.note,
        is_cancel_requested=record.is_cancel_requested,
        submitted_at=record.created_at,
        started_at=record.started_at,
        finished_at=record.finished_at,
        expires_at=retention.build_expiry(record.finished_at),
    )
