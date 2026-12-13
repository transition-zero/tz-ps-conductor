"""Each route calls the `ProjectWorkflows` methods of the same name, so the HTTP API is a
translation of the fluent API and nothing here reaches the warehouse: that is what #817
asks for.

**A save, a restore and a copy of the current version carry ``If-Match``.** A network
write takes it or leaves it, and a write without it writes over the current version. #817
says one person edits a workflow at a time, which that cannot keep, so one of these with
no header answers 428 (decision 5 of #1438). A create takes no header, and nor does a copy
whose body names the version it takes.
"""

from __future__ import annotations

from collections.abc import Callable
from enum import Enum
from typing import Annotated

from fastapi import APIRouter, Depends, Header, Response, status
from fastapi import Body as RequestBody
from tz_ps_datawarehouse import WorkflowChangedError, WorkflowRunStore
from tz_ps_models import VersionId
from tz_ps_workflow import (
    ProjectWorkflows,
    StoredWorkflow,
    WorkflowRun,
    get_workflow_run,
)
from tz_ps_workflow.errors import MalformedNameError, ReservedNameError, WorkflowError

from tz_ps_http import schemas
from tz_ps_http.errors import (
    InvalidWorkflowError,
    PreconditionRequiredError,
    UnconvertibleGraphError,
    UnreadableWorkflowError,
)
from tz_ps_http.problems import build_placed_error
from tz_ps_http.routes import API_PREFIX, get_workflow_run_store_dependency
from tz_ps_http.segments import (
    WorkflowNameSegment,
    parse_if_match,
    parse_project_segment,
    parse_stored_version_query,
    parse_version_segment,
)
from tz_ps_http.workflow_forms import WorkflowForm, build_function_signatures, build_workflow_form
from tz_ps_http.workflow_replay import NESTED_TOO_DEEP, build_workflow
from tz_ps_http.workflow_run_resources import build_workflow_run_resource

router = APIRouter()

_IfMatch = Annotated[VersionId | None, Depends(parse_if_match)]
_IdempotencyKey = Annotated[str | None, Header(min_length=1)]
_WorkflowRunStore = Annotated[WorkflowRunStore, Depends(get_workflow_run_store_dependency)]
_VersionSegment = Annotated[VersionId, Depends(parse_version_segment)]
_VersionQuery = Annotated[VersionId | None, Depends(parse_stored_version_query)]
_TAGS: list[str | Enum] = ["workflows"]


def build_project_workflows(
    project: Annotated[str, Depends(parse_project_segment)],
) -> ProjectWorkflows:
    """Raises ProjectNotFoundError for a project that does not exist, before the route
    body runs."""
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
    workflow = build_workflow(body.workflow)
    stored = _run_and_locate_document_refusals(
        lambda: workflows.add(workflow, title=body.title, description=body.description)
    )
    return _build_answer(workflows, stored, response)


@router.post(
    "/projects/{project}/workflows:check",
    operation_id="check_workflow",
    response_model=schemas.WorkflowCheck,
    responses=schemas.build_problem_responses(404, 422),
    tags=_TAGS,
    description=(
        "Answer the module a save of this document would store, or the one refusal it "
        "would answer, with the step and parameter it belongs to. Nothing is written."
    ),
)
def check_workflow(
    workflows: _Workflows, body: schemas.WorkflowCheckRequest
) -> schemas.WorkflowCheck:
    try:
        workflow = build_workflow(body.workflow)
        code = _run_and_locate_document_refusals(lambda: workflows.build_stored_code(workflow))
    except InvalidWorkflowError as refusal:
        return schemas.WorkflowCheck(code=None, refusal=build_placed_error(refusal), functions=None)
    return schemas.WorkflowCheck(
        code=code, refusal=None, functions=build_function_signatures(workflow)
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
        "stores is refused. The move and the new version are one write, so a refused save "
        "leaves the workflow under its old name at the version you read. The move also takes "
        "the workflow's runs and their saved step outputs to the new name; a run of no stored "
        "version keeps the name it ran under. A workflow with a run in progress is not "
        "renamed."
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
    # The build goes before the write, so a document the fluent API refuses answers 422 and
    # writes nothing.
    workflow = build_workflow(body.workflow)

    stored = _run_and_locate_document_refusals(
        lambda: workflows.save(
            workflow,
            title=body.title,
            description=body.description,
            expected_version_id=expected,
            moved_from=name,
        )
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
        "variable. A variable the body leaves out takes the workflow's own default, or, "
        "where the body names an earlier run, the value that run gave it. A variable of "
        "type NetworkRef takes the network's current version: one with no `version_id` is "
        "pinned to it, and a start that names another version is refused, where a run from "
        "a step may name any version the network still holds. "
        "`If-Match` names the workflow version the modeller saw, and a start whose "
        "workflow has moved on since is refused with 412. `Idempotency-Key` makes a "
        "retried start answer the first run rather than start a second one. One workflow "
        "has one run in progress. `up_to` names the step, the pass or the loop to stop "
        "after, and the run then ends `stopped`. `from_run_id` and `from_step_key`, which "
        "go together, start the run from a step of an earlier run of this workflow: each "
        "recorded step before that step is reused, and a variable the body leaves out "
        "takes the value the earlier run gave it."
    ),
)
def create_workflow_run(
    workflows: _Workflows,
    name: WorkflowNameSegment,
    response: Response,
    store: _WorkflowRunStore,
    body: Annotated[schemas.WorkflowRunCreate | None, RequestBody()] = None,
    idempotency_key: _IdempotencyKey = None,
    if_match: _IfMatch = None,
) -> schemas.WorkflowRun:
    stored = _open_at_the_version_the_modeller_saw(workflows, name, if_match)
    asked = body or schemas.WorkflowRunCreate()
    run = _create_run(stored, asked, idempotency_key)
    response.headers["Location"] = f"{API_PREFIX}/workflow-runs/{run.run_id}"
    return build_workflow_run_resource(store.get(run.run_id))


def _create_run(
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
    responses=schemas.build_problem_responses(404, 422),
    tags=_TAGS,
    description="Every version of the workflow, oldest first. The history is one straight line.",
)
def list_workflow_versions(
    workflows: _Workflows, name: WorkflowNameSegment
) -> schemas.StoredWorkflowVersionPage:
    held = workflows.list_versions(name)
    return schemas.StoredWorkflowVersionPage(
        items=[schemas.build_stored_workflow_version(version) for version in held]
    )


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
    responses=schemas.build_problem_responses(404, 409, 412, 422, 428),
    tags=_TAGS,
    description=(
        "Store a version of the workflow as the first version of a new one. The copy's "
        "code holds its own name, so its hash differs from the source's. `If-Match` names "
        "the version the editor read, and must be the version the copy takes: a copy that "
        "names no `version_id` takes the current version, so the header is required there, "
        "and the copy answers 412 when another person saved the workflow since. A copy of "
        "a version whose stored code no longer reads back answers 409: the copy writes "
        "that code with its own name in it, so it has to read it first."
    ),
)
def copy_workflow(
    workflows: _Workflows,
    name: WorkflowNameSegment,
    body: schemas.StoredWorkflowCopy,
    response: Response,
    if_match: _IfMatch = None,
) -> schemas.StoredWorkflow:
    stored = _copy_under_a_named_destination(
        workflows, name, body, _read_the_copy_precondition(name, body, if_match)
    )
    return _build_answer(workflows, stored, response)


def _run_and_locate_name_refusals[T](write: Callable[[], T], location: str) -> T:
    """A name a stored workflow cannot take, such as the editor's own route name, is
    refused with the workflow package's own error. The problem mapping holds no entry for
    it, so the request would answer 500 for a name the client sent. ``location`` is the
    field that carried the name."""
    try:
        return write()
    except (MalformedNameError, ReservedNameError) as refusal:
        raise InvalidWorkflowError(location, str(refusal)) from refusal


def _run_and_locate_document_refusals[T](work: Callable[[], T]) -> T:
    """A check, a create and a save each generate the module and have Python read it, so a
    module nested deeper than Python reads is refused at the steps before anything is
    stored."""
    try:
        return _run_and_locate_name_refusals(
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


def _copy_under_a_named_destination(
    workflows: ProjectWorkflows,
    name: str,
    body: schemas.StoredWorkflowCopy,
    expected: VersionId | None,
) -> StoredWorkflow:
    """The destination name is a field of the body, so a name the fluent API refuses
    answers 422 at that field. A source whose stored code does not read back answers 409,
    because the copy has to write that code under its own name."""
    try:
        return _run_and_locate_name_refusals(
            lambda: workflows.copy(
                name,
                to_name=body.name,
                version_id=_build_version_id(body.version_id),
                title=body.title,
                expected_version_id=expected,
            ),
            "body.name",
        )
    except WorkflowError as unreadable:
        raise UnreadableWorkflowError(name, str(unreadable)) from unreadable
    except SyntaxError as unreadable:
        raise UnreadableWorkflowError(name, unreadable.msg) from unreadable
    except RecursionError as unreadable:
        raise UnreadableWorkflowError(name, NESTED_TOO_DEEP) from unreadable


def _read_the_copy_precondition(
    name: str, body: schemas.StoredWorkflowCopy, if_match: VersionId | None
) -> VersionId | None:
    """A copy that names no version takes the current one, so it carries ``If-Match`` as a
    save does: without it the copy could take a version written after the editor read the
    workflow (decision 5 of #1438). A copy that names a version needs no header, and a
    header naming another version is the request disagreeing with itself, which is not the
    workflow having changed.
    """
    if body.version_id is None:
        return _get_if_match(name, if_match)
    if if_match is not None and if_match != body.version_id:
        raise InvalidWorkflowError(
            "body.version_id",
            f"If-Match names version {str(if_match)!r} and the copy takes version "
            f"{body.version_id!r}. Name {body.version_id!r} in If-Match, or leave "
            "version_id out of the body to copy the current version",
        )
    return if_match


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
        version=schemas.build_stored_workflow_version(record.version),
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


def _get_if_match(name: str, if_match: VersionId | None) -> VersionId:
    if if_match is None:
        raise PreconditionRequiredError(name)
    return if_match


def _build_version_id(given: str | None) -> VersionId:
    return VersionId.LATEST if given is None else VersionId(given)
