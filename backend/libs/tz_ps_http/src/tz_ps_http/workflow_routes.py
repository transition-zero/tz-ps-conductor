"""The HTTP routes of a stored workflow.

Each route calls the `ProjectWorkflows` methods of the same name, so the HTTP API is a
translation of the fluent API and nothing here reaches the warehouse: that is what #817
asks for. The save is the one route that calls two, because a document under another name
moves the workflow before the save writes its version.

**Every write to a workflow carries ``If-Match``.** A network write takes it or leaves it,
and a write without it writes over the current version. #817 says one person edits a
workflow at a time, which that cannot keep, so a write with no header answers 428
(decision 5 of #1438).
"""

from __future__ import annotations

from enum import Enum
from typing import Annotated

from fastapi import APIRouter, Depends, Header, Path, Response, status
from fastapi import Body as RequestBody
from tz_ps_datawarehouse import WorkflowChangedError, WorkflowRunStore
from tz_ps_models import RunRetention, VersionId, WorkflowVersionInfo
from tz_ps_workflow import ProjectWorkflows, StoredWorkflow, WorkflowRun, get_workflow_run
from tz_ps_workflow.errors import WorkflowError

from tz_ps_conductor.dependencies import get_run_retention
from tz_ps_http import schemas
from tz_ps_http.errors import (
    InvalidWorkflowError,
    PreconditionRequiredError,
    UnconvertibleGraphError,
)
from tz_ps_http.routes import API_PREFIX, get_workflow_run_store_dependency
from tz_ps_http.segments import parse_if_match, parse_project_segment
from tz_ps_http.workflow_forms import WorkflowForm, build_workflow_form
from tz_ps_http.workflow_replay import build_workflow
from tz_ps_http.workflow_run_resources import build_workflow_run_resource

router = APIRouter()

_ProjectSegment = Annotated[str, Depends(parse_project_segment)]
_IfMatch = Annotated[VersionId | None, Depends(parse_if_match)]
WorkflowNameSegment = Annotated[str, Path(min_length=1)]
_IdempotencyKey = Annotated[str | None, Header(min_length=1)]
_WorkflowRunStore = Annotated[WorkflowRunStore, Depends(get_workflow_run_store_dependency)]
_RunRetention = Annotated[RunRetention, Depends(get_run_retention)]
_TAGS: list[str | Enum] = ["workflows"]


def build_project_workflows(project: str) -> ProjectWorkflows:
    """A FastAPI dependency in its own function, so a test can override it."""
    return ProjectWorkflows.get(project)


def _get_workflows(project: str) -> ProjectWorkflows:
    return build_project_workflows(project)


@router.post(
    "/projects/{project}/workflows",
    operation_id="create_workflow",
    response_model=schemas.StoredWorkflow,
    status_code=status.HTTP_201_CREATED,
    responses=schemas.build_problem_responses(404, 409, 422),
    tags=_TAGS,
    description=(
        "Store a workflow's first version. The document is replayed as calls to the "
        "fluent API, which generates the Python module the version names."
    ),
)
def create_workflow(
    project: _ProjectSegment, body: schemas.StoredWorkflowCreate, response: Response
) -> schemas.StoredWorkflow:
    workflows = _get_workflows(project)
    stored = workflows.add(
        build_workflow(body.workflow), title=body.title, description=body.description
    )
    return _build_answer(workflows, stored, response)


@router.get(
    "/projects/{project}/stored-workflows",
    operation_id="list_stored_workflows",
    response_model=schemas.StoredWorkflowPage,
    responses=schemas.build_problem_responses(404),
    tags=_TAGS,
    description=(
        "Each workflow the project stores, at its current version. `list_workflows` "
        "lists the workflows that runs name instead."
    ),
)
def list_stored_workflows(project: _ProjectSegment) -> schemas.StoredWorkflowPage:
    held = _get_workflows(project).list()
    return schemas.StoredWorkflowPage(
        items=[
            schemas.StoredWorkflowSummary(
                name=record.key.name, version=_build_version(record.version)
            )
            for record in held
        ]
    )


@router.post(
    "/projects/{project}/workflows:check",
    operation_id="check_workflow",
    response_model=schemas.WorkflowCheck,
    responses=schemas.build_problem_responses(404, 422),
    tags=_TAGS,
    description=(
        "Replay the document as calls to the fluent API, as a save does, and answer the "
        "Python module it writes. A document the builder refuses answers no code and the "
        "refusal, with the step and the parameter it belongs to. No version is written."
    ),
)
def check_workflow(
    project: _ProjectSegment, body: schemas.WorkflowCheckRequest
) -> schemas.WorkflowCheck:
    # The project is read so a check against a project that is gone answers 404, as a save
    # does, and nothing of it reaches the replay.
    _get_workflows(project)
    try:
        workflow = build_workflow(body.workflow)
    except InvalidWorkflowError as refused:
        return schemas.WorkflowCheck(code=None, refusal=_build_refusal(refused))
    return schemas.WorkflowCheck(code=workflow.build_module(), refusal=None)


def _build_refusal(refused: InvalidWorkflowError) -> schemas.WorkflowRefusal:
    return schemas.WorkflowRefusal(
        message=str(refused),
        location=refused.location,
        step_id=refused.step_id,
        parameter=refused.parameter,
    )


@router.put(
    "/projects/{project}/workflows/{name}",
    operation_id="save_workflow",
    response_model=schemas.StoredWorkflow,
    responses=schemas.build_problem_responses(404, 409, 412, 422, 428),
    tags=_TAGS,
    description=(
        "Store a new version of the workflow. `If-Match` names the version the editor "
        "read, and is required: a write without it could lose another person's edit with "
        "no message. A document that names another workflow renames this one: the move "
        "takes the whole version history to the new name, the new version sits on top of "
        "it, and the old name then answers 404. A move onto a name the project already "
        "stores is refused."
    ),
)
def save_workflow(
    project: _ProjectSegment,
    name: WorkflowNameSegment,
    body: schemas.StoredWorkflowUpdate,
    response: Response,
    if_match: _IfMatch = None,
) -> schemas.StoredWorkflow:
    workflows = _get_workflows(project)
    expected = _get_if_match(name, if_match)
    # The build goes before the move, so a document the fluent API refuses answers 422 and
    # moves nothing.
    workflow = build_workflow(body.workflow)
    _rename_if_the_name_changed(workflows, name, body.workflow, expected)
    stored = workflows.save(
        workflow, title=body.title, description=body.description, expected_version_id=expected
    )
    return _build_answer(workflows, stored, response)


@router.post(
    "/projects/{project}/workflows/{name}/runs",
    operation_id="create_workflow_run",
    status_code=status.HTTP_202_ACCEPTED,
    response_model=schemas.WorkflowRun,
    responses=schemas.build_problem_responses(404, 409, 412, 422),
    tags=["workflow-runs"],
    description=(
        "Start a run of the workflow's current version. `values` holds the value of each "
        "variable, and a variable the body leaves out takes the workflow's own default. A "
        "variable of type NetworkRef takes the network's current version: one with no "
        "`version_id` is pinned to it, and one that names another version is refused. "
        "`If-Match` names the workflow version the modeller saw, and a start whose "
        "workflow has moved on since is refused with 412. `Idempotency-Key` makes a "
        "retried start answer the first run rather than start a second one. One workflow "
        "has one run in progress."
    ),
)
def create_workflow_run(
    project: _ProjectSegment,
    name: WorkflowNameSegment,
    response: Response,
    store: _WorkflowRunStore,
    retention: _RunRetention,
    body: Annotated[schemas.WorkflowRunCreate | None, RequestBody()] = None,
    idempotency_key: _IdempotencyKey = None,
    if_match: _IfMatch = None,
) -> schemas.WorkflowRun:
    stored = _open_at_the_version_the_modeller_saw(_get_workflows(project), name, if_match)
    asked = body or schemas.WorkflowRunCreate()
    run = _start_run(stored, asked, idempotency_key)
    response.headers["Location"] = f"{API_PREFIX}/workflow-runs/{run.run_id}"
    return build_workflow_run_resource(store.get(run.run_id), retention)


def _start_run(
    stored: StoredWorkflow, asked: schemas.WorkflowRunCreate, idempotency_key: str | None
) -> WorkflowRun:
    """A body that names an earlier run starts from a step of it, and the schema already
    refuses one of ``from_run_id`` and ``from_step_key`` without the other.

    ``solve_params`` goes on as ``None`` when the body leaves it out, because a run from a
    step then reuses the earlier run's.
    """
    if asked.from_run_id is None or asked.from_step_key is None:
        return stored.run(
            solve_params=asked.solve_params,
            idempotency_key=idempotency_key,
            up_to=asked.up_to,
            **asked.values,
        )
    return stored.run_from(
        get_workflow_run(asked.from_run_id),
        asked.from_step_key,
        up_to=asked.up_to,
        solve_params=asked.solve_params,
        idempotency_key=idempotency_key,
        **asked.values,
    )


def _open_at_the_version_the_modeller_saw(
    workflows: ProjectWorkflows, name: str, if_match: VersionId | None
) -> StoredWorkflow:
    """The current version, refused when ``If-Match`` names an earlier one. The run is of
    the current version either way, so the header is a guard and never a version to run."""
    stored = workflows.open(name)
    current = stored.version.version_id
    if if_match is not None and if_match != current:
        raise WorkflowChangedError(stored.key, if_match, VersionId(current))
    return stored


@router.get(
    "/projects/{project}/workflows/{name}",
    operation_id="get_workflow",
    response_model=schemas.StoredWorkflow,
    responses=schemas.build_problem_responses(404, 422),
    tags=_TAGS,
    description=(
        "The workflow at `version`, or at its current version. `code` is the Python "
        "module and is the source of truth; `workflow` is that module read back into the "
        "JSON form, and is null with `unreadable_reason` set when a step package this "
        "server does not have, or has in another version, stops it reading back."
    ),
)
def get_workflow(
    project: _ProjectSegment,
    name: WorkflowNameSegment,
    response: Response,
    version: str | None = None,
) -> schemas.StoredWorkflow:
    workflows = _get_workflows(project)
    return _read(workflows, name, _build_version_id(version), response)


@router.get(
    "/projects/{project}/workflows/{name}/versions",
    operation_id="list_workflow_versions",
    response_model=schemas.StoredWorkflowVersionPage,
    responses=schemas.build_problem_responses(404),
    tags=_TAGS,
    description="Every version of the workflow, oldest first. The history is one straight line.",
)
def list_workflow_versions(
    project: _ProjectSegment, name: WorkflowNameSegment
) -> schemas.StoredWorkflowVersionPage:
    held = _get_workflows(project).list_versions(name)
    return schemas.StoredWorkflowVersionPage(items=[_build_version(version) for version in held])


@router.post(
    "/projects/{project}/workflows/{name}/versions/{version_id}:restore",
    operation_id="restore_workflow_version",
    response_model=schemas.StoredWorkflow,
    responses=schemas.build_problem_responses(404, 412, 422, 428),
    tags=_TAGS,
    description=(
        "Store the code of the named version as a new version on top of the current one. "
        "The history keeps every version; restoring the current version writes nothing."
    ),
)
def restore_workflow_version(
    project: _ProjectSegment,
    name: WorkflowNameSegment,
    version_id: str,
    body: schemas.StoredWorkflowRestore,
    response: Response,
    if_match: _IfMatch = None,
) -> schemas.StoredWorkflow:
    workflows = _get_workflows(project)
    expected = _get_if_match(name, if_match)
    record = workflows.restore_version(
        name, VersionId(version_id), expected_version_id=expected, title=body.title
    )
    return _read(workflows, record.key.name, record.version.version_id, response)


@router.post(
    "/projects/{project}/workflows/{name}:copy",
    operation_id="copy_workflow",
    response_model=schemas.StoredWorkflow,
    status_code=status.HTTP_201_CREATED,
    responses=schemas.build_problem_responses(404, 409, 422),
    tags=_TAGS,
    description=(
        "Store a version of the workflow as the first version of a new one. The copy's "
        "code holds its own name, so its hash differs from the source's."
    ),
)
def copy_workflow(
    project: _ProjectSegment,
    name: WorkflowNameSegment,
    body: schemas.StoredWorkflowCopy,
    response: Response,
) -> schemas.StoredWorkflow:
    workflows = _get_workflows(project)
    stored = workflows.copy(
        name,
        to_name=body.name,
        version_id=_build_version_id(body.version_id),
        title=body.title,
    )
    return _build_answer(workflows, stored, response)


def _build_answer(
    workflows: ProjectWorkflows, stored: StoredWorkflow, response: Response
) -> schemas.StoredWorkflow:
    """A write answers through the same path a read takes, so a client that saves and a
    client that reads see one shape.

    This is the documented exception to "never read the version back after the write"
    (`backend/CLAUDE.md`), which exists so a failed read cannot answer an error for a
    version that was written. Nothing this read does can fail for a version the write just
    stored: the code object is the one the write put there, or for a restore one that
    predates it, and the form conversion answers `unreadable_reason` rather than raising.
    Building the body from the write result instead would make the write API return the
    code text as well as its hash, and a restore has no such text to return.
    """
    return _read(workflows, stored.key.name, stored.version.version_id, response)


def _read(
    workflows: ProjectWorkflows, name: str, version_id: VersionId, response: Response
) -> schemas.StoredWorkflow:
    record = workflows.get_record(name, version_id=version_id)
    form, reason = _build_form_or_reason(workflows, name, record.version.version_id)
    response.headers["ETag"] = f'"{record.version.version_id}"'
    return schemas.StoredWorkflow(
        project=workflows.project,
        name=record.key.name,
        version=_build_version(record.version),
        version_count=record.version_count,
        code=workflows.read_code(name, version_id=record.version.version_id),
        workflow=form,
        unreadable_reason=reason,
    )


def _build_form_or_reason(
    workflows: ProjectWorkflows, name: str, version_id: VersionId
) -> tuple[WorkflowForm | None, str | None]:
    """The JSON form of the stored code, or the reason it does not read back. The code is
    the source of truth, so a step package this server lacks costs the form, not the
    read: decision 11 of #1438."""
    try:
        stored = workflows.open(name, version_id=version_id)
        return build_workflow_form(stored.workflow._graph), None
    except (WorkflowError, UnconvertibleGraphError) as unreadable:
        # The conversion is inside the guard: a graph the form cannot hold, such as one
        # with a step two packages announce, costs the form and not the read.
        return None, str(unreadable)


def _build_version(version: WorkflowVersionInfo) -> schemas.StoredWorkflowVersion:
    copied = version.copied_from
    return schemas.StoredWorkflowVersion(
        version_id=version.version_id,
        version_number=version.version_number,
        title=version.title,
        description=version.description,
        author=version.author,
        code_hash=version.code_hash,
        created_at=version.created_at,
        parent_version_id=version.parent_version_id,
        restored_from=version.restored_from,
        copied_from=(
            None
            if copied is None
            else schemas.WorkflowCopiedFrom(
                project=copied.project, workflow=copied.workflow, version_id=copied.version_id
            )
        ),
    )


def _get_if_match(name: str, if_match: VersionId | None) -> VersionId:
    if if_match is None:
        raise PreconditionRequiredError(name)
    return if_match


def _rename_if_the_name_changed(
    workflows: ProjectWorkflows, name: str, form: WorkflowForm, expected: VersionId
) -> None:
    """The document's name is the workflow's name, so a document under another name moves
    the workflow and its whole history there: decision 8 of #1438. The move writes no
    version, so the save that follows still names ``expected`` as the version it read."""
    if form.name != name:
        workflows.rename(name, to_name=form.name, expected_version_id=expected)


def _build_version_id(given: str | None) -> VersionId:
    return VersionId.LATEST if given is None else VersionId(given)
