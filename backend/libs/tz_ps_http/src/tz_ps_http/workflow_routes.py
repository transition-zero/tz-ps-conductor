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

from collections.abc import Callable
from enum import Enum
from typing import Annotated

from fastapi import APIRouter, Depends, Response, status
from tz_ps_models import VersionId, WorkflowVersionInfo
from tz_ps_workflow import ProjectWorkflows, StoredWorkflow
from tz_ps_workflow.errors import MalformedNameError, ReservedNameError, WorkflowError

from tz_ps_http import schemas
from tz_ps_http.errors import (
    InvalidWorkflowError,
    PreconditionRequiredError,
    UnconvertibleGraphError,
)
from tz_ps_http.segments import (
    WorkflowNameSegment,
    parse_if_match,
    parse_project_segment,
    parse_stored_version_query,
    parse_version_segment,
)
from tz_ps_http.workflow_forms import WorkflowForm, build_workflow_form
from tz_ps_http.workflow_replay import build_workflow

router = APIRouter()

_IfMatch = Annotated[VersionId | None, Depends(parse_if_match)]
_VersionSegment = Annotated[VersionId, Depends(parse_version_segment)]
_VersionQuery = Annotated[VersionId | None, Depends(parse_stored_version_query)]
_TAGS: list[str | Enum] = ["workflows"]


def build_project_workflows(
    project: Annotated[str, Depends(parse_project_segment)],
) -> ProjectWorkflows:
    """Raises ProjectNotFoundError for a project that does not exist, before the route
    body runs. A test overrides this dependency to hand the routes its own warehouse."""
    return ProjectWorkflows.get(project)


_Workflows = Annotated[ProjectWorkflows, Depends(build_project_workflows)]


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
    workflows: _Workflows, body: schemas.StoredWorkflowCreate, response: Response
) -> schemas.StoredWorkflow:
    stored = _run_and_locate_name_refusals(
        lambda: workflows.add(
            build_workflow(body.workflow), title=body.title, description=body.description
        ),
        "name",
    )
    return _build_answer(workflows, stored, response)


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
    workflows: _Workflows,
    name: WorkflowNameSegment,
    body: schemas.StoredWorkflowUpdate,
    response: Response,
    if_match: _IfMatch = None,
) -> schemas.StoredWorkflow:
    expected = _get_if_match(name, if_match)
    # The build goes before the move, so a document the fluent API refuses answers 422 and
    # moves nothing.
    workflow = build_workflow(body.workflow)

    def write() -> StoredWorkflow:
        _rename_if_the_name_changed(workflows, name, body.workflow, expected)
        return workflows.save(
            workflow, title=body.title, description=body.description, expected_version_id=expected
        )

    stored = _run_and_locate_name_refusals(write, "name")
    return _build_answer(workflows, stored, response)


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
    workflows: _Workflows,
    name: WorkflowNameSegment,
    response: Response,
    version: _VersionQuery = None,
) -> schemas.StoredWorkflow:
    return _read(workflows, name, version or VersionId.LATEST, response)


@router.get(
    "/projects/{project}/workflows/{name}/versions",
    operation_id="list_workflow_versions",
    response_model=schemas.StoredWorkflowVersionPage,
    responses=schemas.build_problem_responses(404),
    tags=_TAGS,
    description="Every version of the workflow, oldest first. The history is one straight line.",
)
def list_workflow_versions(
    workflows: _Workflows, name: WorkflowNameSegment
) -> schemas.StoredWorkflowVersionPage:
    held = workflows.list_versions(name)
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
    workflows: _Workflows,
    name: WorkflowNameSegment,
    version_id: _VersionSegment,
    body: schemas.StoredWorkflowRestore,
    response: Response,
    if_match: _IfMatch = None,
) -> schemas.StoredWorkflow:
    expected = _get_if_match(name, if_match)
    record = workflows.restore_version(
        name, version_id, expected_version_id=expected, title=body.title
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
    workflows: _Workflows,
    name: WorkflowNameSegment,
    body: schemas.StoredWorkflowCopy,
    response: Response,
) -> schemas.StoredWorkflow:
    stored = _copy_under_a_named_destination(workflows, name, body)
    return _build_answer(workflows, stored, response)


def _run_and_locate_name_refusals(
    write: Callable[[], StoredWorkflow], location: str
) -> StoredWorkflow:
    """A name a stored workflow cannot take, such as the editor's own route name, is
    refused by ``ProjectWorkflows`` with the workflow package's own error. The problem
    mapping holds no entry for it, so the request would answer 500 for a name the client
    sent. ``location`` is the field that carried the name."""
    try:
        return write()
    except (MalformedNameError, ReservedNameError) as refusal:
        raise InvalidWorkflowError(location, str(refusal)) from refusal


def _copy_under_a_named_destination(
    workflows: ProjectWorkflows, name: str, body: schemas.StoredWorkflowCopy
) -> StoredWorkflow:
    """The destination name is a field of the body, so a name the fluent API refuses
    answers 422 at that field."""
    return _run_and_locate_name_refusals(
        lambda: workflows.copy(
            name,
            to_name=body.name,
            version_id=_build_version_id(body.version_id),
            title=body.title,
        ),
        "body.name",
    )


def _build_answer(
    workflows: ProjectWorkflows, stored: StoredWorkflow, response: Response
) -> schemas.StoredWorkflow:
    """The answer is read back, as `backend/CLAUDE.md` says this route may, so a project
    rename that commits between the write and this read answers 404 for a version that was
    written."""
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
