from __future__ import annotations

from collections.abc import Callable, Sequence

from tz_ps_models import VersionId, WorkflowRecord, WorkflowRunRecord
from tz_ps_workflow import (
    ProjectWorkflows,
    StoredWorkflow,
    list_parameter_types,
    list_variable_types,
)
from tz_ps_workflow.errors import MalformedNameError, ReservedNameError, WorkflowError

from tz_ps_conductor import ProjectNotFoundError
from tz_ps_http import schemas
from tz_ps_http.errors import InvalidWorkflowError, UnconvertibleGraphError
from tz_ps_http.problems import build_placed_error
from tz_ps_http.workflow_forms import (
    WorkflowForm,
    build_function_signatures,
    build_step_catalog,
    build_workflow_form,
)
from tz_ps_http.workflow_replay import NESTED_TOO_DEEP, build_workflow
from tz_ps_http.workflow_run_resources import build_workflow_run_resource


def read_stored_workflow(
    workflows: ProjectWorkflows, name: str, version_id: VersionId
) -> schemas.StoredWorkflow:
    record = workflows.get_record(name, version_id=version_id)
    form, reason = build_form_or_reason(workflows, name, record.version.version_id)
    return schemas.StoredWorkflow(
        project=workflows.project,
        name=record.key.name,
        version=schemas.build_stored_workflow_version(record.version),
        version_count=record.version_count,
        code=workflows.read_code(name, version_id=record.version.version_id),
        workflow=form,
        unreadable_reason=reason,
    )


def build_form_or_reason(
    workflows: ProjectWorkflows, name: str, version_id: VersionId
) -> tuple[WorkflowForm | None, str | None]:
    """The JSON form of the stored code, or the reason it does not read back. The code is
    the source of truth, so a step package this server lacks costs the form, not the
    read: decision 11 of #1438."""
    try:
        stored = workflows.open(name, version_id=version_id)
    except WorkflowError as unreadable:
        return None, str(unreadable)
    return build_stored_form_or_reason(stored)


def build_stored_form_or_reason(stored: StoredWorkflow) -> tuple[WorkflowForm | None, str | None]:
    """A graph the form cannot hold, such as one with a step two packages announce, costs
    the form and not the read."""
    try:
        return build_workflow_form(stored.workflow._graph), None
    except (WorkflowError, UnconvertibleGraphError) as unreadable:
        return None, str(unreadable)


def build_workflow_check(workflows: ProjectWorkflows, form: WorkflowForm) -> schemas.WorkflowCheck:
    try:
        workflow = build_workflow(form)
        code = run_and_locate_document_refusals(lambda: workflows.build_stored_code(workflow))
    except InvalidWorkflowError as refusal:
        return schemas.WorkflowCheck(code=None, refusal=build_placed_error(refusal), functions=None)
    return schemas.WorkflowCheck(
        code=code, refusal=None, functions=build_function_signatures(workflow)
    )


def run_and_locate_name_refusals[T](write: Callable[[], T], location: str) -> T:
    """A name a stored workflow cannot take, such as the editor's own route name, is
    refused with the workflow package's own error. The problem mapping holds no entry for
    it, so the request would answer 500 for a name the client sent. ``location`` is the
    field that carried the name."""
    try:
        return write()
    except (MalformedNameError, ReservedNameError) as refusal:
        raise InvalidWorkflowError(location, str(refusal)) from refusal


def run_and_locate_document_refusals[T](work: Callable[[], T]) -> T:
    """A check, a create and a save each generate the module and have Python read it, so a
    module nested deeper than Python reads is refused at the steps before anything is
    stored."""
    try:
        return run_and_locate_name_refusals(
            lambda: _run_and_locate_step_name_refusals(work), "name"
        )
    except RecursionError as refusal:
        raise InvalidWorkflowError("steps", NESTED_TOO_DEEP) from refusal
    except SyntaxError as refusal:
        raise InvalidWorkflowError("steps", refusal.msg) from refusal


def _run_and_locate_step_name_refusals[T](work: Callable[[], T]) -> T:
    try:
        return work()
    except ReservedNameError as refusal:
        if refusal.step_id is None:
            raise
        raise InvalidWorkflowError(
            "steps", str(refusal), refusal.step_id, refusal.parameter
        ) from refusal


def read_stored_workflows(project: str) -> dict[str, WorkflowRecord]:
    """The stored workflows by name, or none at all for a project the warehouse does not
    hold: a run keeps the project name it started with, so this listing answers the runs of
    a project that is gone."""
    try:
        return {record.key.name: record for record in ProjectWorkflows.get(project).list()}
    except ProjectNotFoundError:
        return {}


def build_workflow_list(
    stored: dict[str, WorkflowRecord], latest_runs: Sequence[WorkflowRunRecord]
) -> list[schemas.Workflow]:
    """The run order first, so a client reading this listing before the server stored any
    workflow still sees its items where they were."""
    run_by_name = {_read_run_workflow_name(run): run for run in latest_runs}
    listed = [_build_workflow(name, stored.get(name), run) for name, run in run_by_name.items()]
    return listed + [
        _build_workflow(name, stored[name], None)
        for name in sorted(stored)
        if name not in run_by_name
    ]


def _read_run_workflow_name(latest_run: WorkflowRunRecord) -> str:
    name = latest_run.request.workflow_name
    assert name is not None  # the filter keeps no run that names no workflow
    return name


def _build_workflow(
    name: str, stored: WorkflowRecord | None, latest_run: WorkflowRunRecord | None
) -> schemas.Workflow:
    return schemas.Workflow(
        name=name,
        version=None if stored is None else schemas.build_stored_workflow_version(stored.version),
        latest_run=None if latest_run is None else build_workflow_run_resource(latest_run),
    )


def build_workflow_step_page() -> schemas.WorkflowStepPage:
    return schemas.WorkflowStepPage(items=build_step_catalog().list_descriptions())


def build_workflow_variable_type_page() -> schemas.WorkflowVariableTypePage:
    return schemas.WorkflowVariableTypePage(
        items=[
            schemas.WorkflowVariableType(name=held.name, label=held.label)
            for held in list_variable_types()
        ]
    )


def build_workflow_parameter_type_page() -> schemas.WorkflowVariableTypePage:
    return schemas.WorkflowVariableTypePage(
        items=[
            schemas.WorkflowVariableType(name=held.name, label=held.label)
            for held in list_parameter_types()
        ]
    )
