from __future__ import annotations

from collections.abc import Iterator, Mapping
from contextlib import contextmanager
from typing import Annotated, Any, NotRequired, TypedDict, cast

from mcp.server import MCPServer
from mcp.server.mcpserver import Context
from mcp.types import CallToolResult
from pydantic import Field
from tz_ps_datawarehouse import WorkflowAlreadyExistsError, WorkflowNotFoundError, WorkflowRunFilter
from tz_ps_models import (
    StorableText,
    VersionId,
    WorkflowRecord,
    WorkflowRunRecord,
    WorkflowVersionInfo,
)
from tz_ps_workflow import ProjectWorkflows, StoredWorkflow
from tz_ps_workflow.errors import WorkflowError

from tz_ps_conductor.dependencies import get_workflow_run_store
from tz_ps_http import schemas
from tz_ps_http.errors import InvalidWorkflowError, UnreadableWorkflowError
from tz_ps_http.mcp.errors import (
    CheckTooLargeError,
    CopyVersionsDisagreeError,
    CurrentVersionRestoreError,
    FormNamesAnotherWorkflowError,
    NodeNotInWorkflowError,
    NodesTooLargeError,
    NodeTooLargeError,
    RenameToOwnNameError,
    ResponseTooLargeError,
    StaleWorkflowVersionError,
    UnguardedCurrentCopyError,
    UnreadableFormError,
    VersionTooLargeError,
    WorkflowAnswerTooLargeError,
    WorkflowRefusedError,
    WriteAnswerTooLargeError,
)
from tz_ps_http.mcp.tool_support import (
    CREATES,
    READ_ONLY,
    REMOVES,
    REPLACES,
    ResponseCap,
    as_version_id,
    build_result,
    build_version_note,
    calculate_response_bytes,
    raise_refusals_as_tool_errors,
    validate_current_workflow_version,
)
from tz_ps_http.schemas import MAX_PAGE_LIMIT
from tz_ps_http.segments import STORED_VERSION_PATTERN
from tz_ps_http.workflow_forms import WorkflowForm
from tz_ps_http.workflow_reads import (
    build_stored_form_or_reason,
    build_workflow_check,
    read_latest_run_name,
    read_stored_workflow,
    run_and_locate_document_refusals,
    run_and_locate_name_refusals,
)
from tz_ps_http.workflow_replay import build_workflow
from tz_ps_http.workflow_writes import copy_under_a_named_destination, read_the_copy_precondition

_BRANCHES = ("then", "otherwise", "body")
_ELLIPSIS = "…"
_UNENCODABLE_FORM = "the form holds a character that cannot be written as UTF-8"
# Longer than the id any adapter mints, so a refusal before a write holds after it.
_LONGEST_VERSION_ID = "0" * 64

_StoredVersionId = Annotated[str, Field(pattern=STORED_VERSION_PATTERN)]


class LatestRun(TypedDict):
    run_id: str
    status: str


class ListedWorkflow(TypedDict):
    name: str
    version_id: str
    version_number: int
    updated_at: str
    latest_run: LatestRun | None


class WorkflowPage(TypedDict):
    project: str
    total: int
    offset: int
    next_offset: int | None
    workflows: list[ListedWorkflow]


class CopiedFrom(TypedDict):
    project: str
    workflow: str
    version_id: str


class PlacedNode(TypedDict):
    place: str
    node: dict[str, Any]


class OutlinedNode(TypedDict):
    place: str
    kind: str
    id: NotRequired[str]
    step: NotRequired[str]
    function: NotRequired[str]


class FunctionHeader(TypedDict):
    name: str
    parameters: list[dict[str, Any]]
    result: dict[str, Any]


class StepField(TypedDict):
    name: str
    type: StepValueType


class StepValueType(TypedDict):
    kind: str
    is_nullable: bool
    allowed_values: NotRequired[list[str]]
    items: NotRequired[list[StepValueType]]
    fields: NotRequired[list[StepField]]


class StepParameter(TypedDict):
    name: str
    type: StepValueType
    is_required: bool
    is_keyword_only: bool
    default: NotRequired[Any]


class FunctionSignature(TypedDict):
    name: str
    parameters: list[StepParameter]
    output: StepValueType


class CheckRefusal(TypedDict):
    location: str
    message: str
    step_id: str | None
    parameter: str | None


class WorkflowChecked(TypedDict):
    """``code`` is left out with ``code_omitted`` when the answer would be over the
    response cap."""

    code: NotRequired[str | None]
    code_omitted: NotRequired[bool]
    refusal: CheckRefusal | None
    functions: list[FunctionSignature] | None


class WorkflowRead(TypedDict):
    """``form`` is null with ``unreadable_reason`` when the stored code does not read
    back, and is left out with ``form_omitted`` when ``outline`` or ``nodes`` answers in
    its place. ``description`` and then ``title`` are left out (``description_omitted``,
    ``title_omitted``) when the answer would otherwise be over the response cap."""

    project: str
    name: str
    version_id: str
    version_number: int
    title: NotRequired[str]
    description: NotRequired[str]
    title_omitted: NotRequired[bool]
    description_omitted: NotRequired[bool]
    created_at: str
    restored_from: str | None
    copied_from: CopiedFrom | None
    version_count: int
    unreadable_reason: str | None
    form: NotRequired[dict[str, Any] | None]
    code: NotRequired[str]
    code_omitted: NotRequired[bool]
    form_omitted: NotRequired[bool]
    variables: NotRequired[list[dict[str, Any]]]
    functions: NotRequired[list[FunctionHeader]]
    outline: NotRequired[list[OutlinedNode]]
    nodes: NotRequired[list[PlacedNode]]


class WorkflowVersionPage(TypedDict):
    project: str
    name: str
    total: int
    offset: int
    next_offset: int | None
    versions: list[dict[str, Any]]


class WorkflowWrite(TypedDict):
    """``form`` is left out with ``form_omitted`` after a restore, when the answer would be
    over the response cap, and when the version does not convert to a form, which
    ``form_reason`` explains. ``title`` is left out (``title_omitted``) when the answer
    would be over the cap without a form, and then ``form_reason`` is cut short, or left
    out. Under a cap that holds no more than the receipt, only ``name`` and ``version_id``
    remain, with ``facts_omitted``."""

    project: NotRequired[str]
    name: str
    version_id: str
    version_number: NotRequired[int]
    version_count: NotRequired[int]
    title: NotRequired[str]
    title_omitted: NotRequired[bool]
    created_at: NotRequired[str]
    facts_omitted: NotRequired[bool]
    form: NotRequired[dict[str, Any]]
    form_omitted: NotRequired[bool]
    form_reason: NotRequired[str]


def add_workflow_tools(server: MCPServer, cap: ResponseCap) -> None:
    @server.tool(annotations=READ_ONLY)
    def list_workflows(
        project: str,
        limit: Annotated[int, Field(ge=1, le=MAX_PAGE_LIMIT)] = 50,
        offset: Annotated[int, Field(ge=0)] = 0,
    ) -> Annotated[CallToolResult, WorkflowPage]:
        """Read one page of the workflows a project stores, by name: each one's current
        version and its latest run, or null for a workflow no run has started.

        ``total`` counts every stored workflow; pass ``next_offset`` back as ``offset``
        while it is not null.
        """
        with raise_refusals_as_tool_errors():
            workflows = ProjectWorkflows.get(project)
            listing = workflows.read_listing()
            names = listing.names_by_version
            latest_by_name = {
                read_latest_run_name(run, names): run
                for run in get_workflow_run_store().list(
                    WorkflowRunFilter(
                        project=project,
                        is_latest_of_each_workflow=True,
                        workflow_names_by_version=names,
                    )
                )
            }
            listed = [
                _build_listed_workflow(record, latest_by_name.get(record.key.name))
                for record in sorted(listing.records, key=lambda record: record.key.name)
            ]
            return cap.build_page_within_cap(
                {"project": workflows.project}, "workflows", listed, offset, limit
            )

    @server.tool(annotations=READ_ONLY)
    def get_workflow(
        project: str,
        workflow: str,
        version_id: Annotated[
            str | None,
            Field(
                pattern=STORED_VERSION_PATTERN,
                description="A version id from list_workflow_versions. Leave it out to read "
                "the current version; '@latest' is not an id.",
            ),
        ] = None,
        with_code: bool = False,
        nodes: list[str] | None = None,
    ) -> Annotated[CallToolResult, WorkflowRead]:
        """Read a stored workflow at ``version_id``, or at its current version: its
        version facts and its ``form``, the JSON an edit writes. Read
        conductor://workflows/guide for what the form's nodes and values mean.

        ``with_code`` adds ``code``, the Python module the version stores. When the
        answer would be over the response cap, ``code`` goes first (``code_omitted``),
        then ``description`` and ``title`` (``description_omitted``, ``title_omitted``),
        then the form, which is answered as an ``outline`` of each node's place, kind, id
        and step or function (``form_omitted``), with the inputs and function headers.
        ``nodes`` names node ids whose entries, with every node inside them, are answered
        alone, each with its place and none twice; ``with_code`` is ignored beside it.
        """
        with raise_refusals_as_tool_errors():
            read = read_stored_workflow(
                ProjectWorkflows.get(project),
                workflow,
                VersionId.LATEST if version_id is None else VersionId(version_id),
            )
            facts = _build_workflow_facts(read)
            form = None if read.workflow is None else read.workflow.model_dump(mode="json")
            if nodes:
                return _build_node_answer(cap, facts, form, read.unreadable_reason, nodes)
            return _build_read_within_cap(cap, facts, form, read.code if with_code else None)

    @server.tool(annotations=READ_ONLY)
    def list_workflow_versions(
        project: str,
        workflow: str,
        limit: Annotated[int, Field(ge=1, le=MAX_PAGE_LIMIT)] = 50,
        offset: Annotated[int, Field(ge=0)] = 0,
    ) -> Annotated[CallToolResult, WorkflowVersionPage]:
        """Read one page of a stored workflow's versions, oldest first. The history is one
        straight line. ``total`` counts every version; pass ``next_offset`` back as
        ``offset`` while it is not null."""
        with raise_refusals_as_tool_errors():
            workflows = ProjectWorkflows.get(project)
            held = workflows.list_versions(workflow)
            versions = [
                schemas.build_stored_workflow_version(version).model_dump(mode="json")
                for version in held
            ]
            for index in range(offset, min(offset + limit, len(versions))):
                versions[index] = _build_version_within_cap(
                    cap, workflows.project, workflow, versions[index]
                )
            try:
                return cap.build_page_within_cap(
                    {"project": workflows.project, "name": workflow},
                    "versions",
                    versions,
                    offset,
                    limit,
                )
            except ResponseTooLargeError as failure:
                raise VersionTooLargeError(workflow, failure.size, failure.cap) from failure

    @server.tool(annotations=READ_ONLY)
    def check_workflow(
        project: str, form: WorkflowForm
    ) -> Annotated[CallToolResult, WorkflowChecked]:
        """Check a workflow's form without saving it: the ``code`` and ``functions`` a
        save would store, or the one ``refusal`` it would answer, with the step and
        parameter it belongs to. Writes nothing. Over the response cap, ``code`` is left
        out (``code_omitted``)."""
        with raise_refusals_as_tool_errors():
            checked = build_workflow_check(ProjectWorkflows.get(project), form)
            dumped = checked.model_dump(mode="json")
            whole = WorkflowChecked(
                code=dumped["code"], refusal=dumped["refusal"], functions=dumped["functions"]
            )
            if calculate_response_bytes(whole) <= cap.max_bytes:
                return build_result(whole)
            if dumped["code"] is None:
                raise CheckTooLargeError(calculate_response_bytes(whole), cap.max_bytes)
            without_code = WorkflowChecked(
                refusal=dumped["refusal"], functions=dumped["functions"], code_omitted=True
            )
            size = calculate_response_bytes(without_code)
            if size > cap.max_bytes:
                raise CheckTooLargeError(size, cap.max_bytes)
            return build_result(without_code)

    @server.tool(annotations=CREATES)
    def create_workflow(
        ctx: Context,
        project: str,
        form: WorkflowForm,
        title: StorableText = "create",
        description: StorableText = "",
    ) -> Annotated[CallToolResult, WorkflowWrite]:
        """Store a new workflow from ``form`` as its first version, under the form's
        ``name``, which the project must not hold. A form the check refuses is refused,
        naming the step and parameter, and nothing is saved.
        """
        with raise_refusals_as_tool_errors(), _raise_check_refusals_as_unsaved():
            _validate_the_receipt_fits(cap, form.name)
            workflows = ProjectWorkflows.get(project)
            stored = run_and_locate_document_refusals(
                lambda: workflows.add(
                    build_workflow(form),
                    title=title,
                    description=description if description.strip() else build_version_note(ctx),
                )
            )
        return _build_write_answer(cap, project, stored)

    @server.tool(annotations=REPLACES)
    def save_workflow(
        ctx: Context,
        project: str,
        workflow: str,
        expected_version_id: _StoredVersionId,
        form: WorkflowForm,
        title: StorableText = "save",
    ) -> Annotated[CallToolResult, WorkflowWrite]:
        """Store ``form`` as a new version of the workflow, on top of
        ``expected_version_id``, the version_id you last read. Every save stores a
        version, even of the form you read. The form's ``name`` must be ``workflow``;
        rename_workflow renames. A form the check refuses is refused, naming the step and
        parameter, and nothing is saved.
        """
        with raise_refusals_as_tool_errors(), _raise_check_refusals_as_unsaved():
            _validate_the_receipt_fits(cap, workflow)
            workflows = ProjectWorkflows.get(project)
            current = validate_current_workflow_version(workflows, workflow, expected_version_id)
            if form.name != workflow:
                raise FormNamesAnotherWorkflowError(workflow, form.name)
            stored = run_and_locate_document_refusals(
                lambda: workflows.save(
                    build_workflow(form),
                    title=title,
                    description=build_version_note(ctx),
                    expected_version_id=current,
                    moved_from=workflow,
                )
            )
        return _build_write_answer(cap, project, stored)

    @server.tool(annotations=REPLACES)
    def rename_workflow(
        ctx: Context,
        project: str,
        workflow: str,
        expected_version_id: _StoredVersionId,
        to_name: str,
    ) -> Annotated[CallToolResult, WorkflowWrite]:
        """Rename the workflow to ``to_name``, a name the project does not hold: its whole
        history moves, its runs follow it, and a new version of ``expected_version_id``
        under the new name goes on top. A workflow whose stored code does not read back
        into a form is not renamed.
        """
        with raise_refusals_as_tool_errors(), _raise_check_refusals_as_unsaved():
            _validate_the_receipt_fits(cap, to_name)
            workflows = ProjectWorkflows.get(project)
            current = validate_current_workflow_version(workflows, workflow, expected_version_id)
            if to_name == workflow:
                raise RenameToOwnNameError(workflow)
            read = _open_with_a_form(workflows, workflow, current)
            with _raise_a_moved_head_over_a_taken_name(workflows, workflow, current):
                # The parsed code, not its form: the form writes an Enum given to a parameter
                # that also takes a str as the bare value, so the step would receive the str.
                stored = run_and_locate_document_refusals(
                    lambda: run_and_locate_name_refusals(
                        lambda: workflows.save(
                            read.workflow.copy(name=to_name),
                            title=f"rename to {to_name}",
                            description=build_version_note(ctx),
                            expected_version_id=current,
                            moved_from=workflow,
                        ),
                        "to_name",
                    )
                )
        return _build_write_answer(cap, project, stored)

    @server.tool(annotations=CREATES)
    def copy_workflow(
        project: str,
        workflow: str,
        to_name: str,
        version_id: _StoredVersionId | None = None,
        expected_version_id: _StoredVersionId | None = None,
        title: StorableText | None = None,
    ) -> Annotated[CallToolResult, WorkflowWrite]:
        """Store a version of the workflow as the first version of a new workflow named
        ``to_name``. ``version_id`` names the version to copy; without it the copy takes
        the current version, and ``expected_version_id``, the version_id you last read, is
        required and must still be current. With ``version_id``, leave
        ``expected_version_id`` out or send the same id. The copy takes the source
        version's title unless ``title`` is given.
        """
        with raise_refusals_as_tool_errors():
            _validate_the_receipt_fits(cap, to_name)
            _validate_the_copy_guard(version_id, expected_version_id)
            body = schemas.StoredWorkflowCopy(name=to_name, version_id=version_id, title=title)
            stored = copy_under_a_named_destination(
                ProjectWorkflows.get(project),
                workflow,
                body,
                read_the_copy_precondition(workflow, body, as_version_id(expected_version_id)),
            )
        return _build_write_answer(cap, project, stored)

    @server.tool(annotations=REMOVES)
    def restore_workflow_version(
        project: str,
        workflow: str,
        version_id: _StoredVersionId,
        expected_version_id: _StoredVersionId,
        title: StorableText | None = None,
    ) -> Annotated[CallToolResult, WorkflowWrite]:
        """Store the code of an earlier version as a new version on top of
        ``expected_version_id``, the version_id you last read. The history keeps every
        version. The answer holds no form; read it with get_workflow.
        """
        with raise_refusals_as_tool_errors():
            _validate_the_receipt_fits(cap, workflow)
            workflows = ProjectWorkflows.get(project)
            current = validate_current_workflow_version(workflows, workflow, expected_version_id)
            if VersionId(version_id) == current:
                raise CurrentVersionRestoreError(workflow, version_id)
            record = workflows.restore_version(
                workflow, VersionId(version_id), expected_version_id=current, title=title
            )
        facts = _build_write_facts(project, record.key.name, record.version, record.version_count)
        return _build_capped_write_answer(cap, facts, None, None)


@contextmanager
def _raise_check_refusals_as_unsaved() -> Iterator[None]:
    try:
        yield
    except InvalidWorkflowError as refusal:
        raise WorkflowRefusedError(
            refusal.location, str(refusal), refusal.step_id, refusal.parameter
        ) from refusal


def _open_with_a_form(
    workflows: ProjectWorkflows, name: str, version_id: VersionId
) -> StoredWorkflow:
    try:
        stored = workflows.open(name, version_id=version_id)
    except WorkflowError as unreadable:
        raise UnreadableWorkflowError(name, str(unreadable)) from unreadable
    form, reason = build_stored_form_or_reason(stored)
    if form is None:
        raise UnreadableWorkflowError(name, reason or "")
    return stored


@contextmanager
def _raise_a_moved_head_over_a_taken_name(
    workflows: ProjectWorkflows, name: str, expected: VersionId
) -> Iterator[None]:
    """The warehouse refuses a taken destination before it compares the source's head, so
    a head that moved after the tool's own check would otherwise be reported as the name
    alone, and the client would retry the stale version under another name."""
    try:
        yield
    except WorkflowAlreadyExistsError as taken:
        try:
            head = workflows.get_record(name).version.version_id
        except WorkflowNotFoundError:
            raise taken from None
        if head != expected:
            raise StaleWorkflowVersionError(name, str(expected), str(head)) from taken
        raise


def _validate_the_copy_guard(version_id: str | None, expected: str | None) -> None:
    """Checked before ``read_the_copy_precondition``, whose refusals speak of If-Match."""
    if version_id is None and expected is None:
        raise UnguardedCurrentCopyError
    if version_id is not None and expected is not None and expected != version_id:
        raise CopyVersionsDisagreeError(version_id, expected)


def _build_write_answer(cap: ResponseCap, project: str, stored: StoredWorkflow) -> CallToolResult:
    form, reason = build_stored_form_or_reason(stored)
    dumped = None if form is None else form.model_dump(mode="json")
    if dumped is not None and not _is_encodable(dumped):
        dumped, reason = None, _UNENCODABLE_FORM
    elif reason is not None and not _is_encodable(reason):
        reason = _UNENCODABLE_FORM
    facts = _build_write_facts(project, stored.key.name, stored.version, stored.version_count)
    return _build_capped_write_answer(cap, facts, dumped, reason)


def _build_capped_write_answer(
    cap: ResponseCap, facts: WorkflowWrite, form: dict[str, Any] | None, reason: str | None
) -> CallToolResult:
    """The version is stored by now, so nothing here may turn it into an error. The form,
    then the title, then ``form_reason`` give way to the cap, then the rest of the facts;
    ``name`` and ``version_id`` never do."""
    answer: dict[str, Any] = dict(facts)
    for answer in _iterate_write_answers(facts, form, reason, cap.max_bytes):
        size = _calculate_size_if_encodable(answer)
        if size is not None and size <= cap.max_bytes:
            break
    return build_result(answer)


def _iterate_write_answers(
    facts: WorkflowWrite, form: dict[str, Any] | None, reason: str | None, max_bytes: int
) -> Iterator[dict[str, Any]]:
    """Each answer slimmer than the one before; the last is the receipt."""
    if form is not None:
        yield {**facts, "form": form}
    omitted: dict[str, Any] = {**facts, "form_omitted": True}
    if reason is not None:
        omitted["form_reason"] = reason
    yield omitted
    untitled = {key: value for key, value in omitted.items() if key != "title"}
    untitled["title_omitted"] = True
    yield untitled
    if reason is not None:
        shorter = _build_answer_with_a_shorter_reason(untitled, max_bytes)
        if shorter is not None:
            yield shorter
        yield {key: value for key, value in untitled.items() if key != "form_reason"}
    yield _build_receipt(facts["name"], facts["version_id"])


def _build_receipt(name: str, version_id: str) -> dict[str, Any]:
    return {"name": name, "version_id": version_id, "facts_omitted": True, "form_omitted": True}


def _validate_the_receipt_fits(cap: ResponseCap, name: str) -> None:
    """Checked before a write, which cannot be taken back when its answer is too large."""
    size = _calculate_size_if_encodable(_build_receipt(name, _LONGEST_VERSION_ID))
    if size is not None and size > cap.max_bytes:
        raise WriteAnswerTooLargeError(name, size, cap.max_bytes)


def _calculate_size_if_encodable(answer: Mapping[str, Any]) -> int | None:
    try:
        return calculate_response_bytes(answer)
    except UnicodeEncodeError:
        return None


def _is_encodable(value: Any) -> bool:
    return _calculate_size_if_encodable({"value": value}) is not None


def _build_answer_with_a_shorter_reason(
    answer: dict[str, Any], max_bytes: int
) -> dict[str, Any] | None:
    """Cutting a byte of the reason cuts at least a byte of the JSON, so the answer fits."""
    reason = answer["form_reason"].encode()
    kept = len(reason) - (calculate_response_bytes(answer) - max_bytes) - len(_ELLIPSIS.encode())
    if kept <= 0:
        return None
    return {**answer, "form_reason": reason[:kept].decode(errors="ignore") + _ELLIPSIS}


def _build_write_facts(
    project: str, name: str, version: WorkflowVersionInfo, version_count: int
) -> WorkflowWrite:
    return {
        "project": project,
        "name": name,
        "version_id": str(version.version_id),
        "version_number": version.version_number,
        "version_count": version_count,
        "title": version.title,
        "created_at": version.created_at.isoformat(),
    }


def _build_listed_workflow(
    record: WorkflowRecord, latest_run: WorkflowRunRecord | None
) -> ListedWorkflow:
    version = record.version
    return {
        "name": record.key.name,
        "version_id": version.version_id,
        "version_number": version.version_number,
        "updated_at": version.created_at.isoformat(),
        "latest_run": None
        if latest_run is None
        else {"run_id": latest_run.run_id, "status": latest_run.status},
    }


def _build_workflow_facts(read: schemas.StoredWorkflow) -> WorkflowRead:
    version = read.version
    copied = version.copied_from
    return {
        "project": read.project,
        "name": read.name,
        "version_id": version.version_id,
        "version_number": version.version_number,
        "title": version.title,
        "description": version.description,
        "created_at": version.created_at.isoformat(),
        "restored_from": version.restored_from,
        "copied_from": None
        if copied is None
        else {
            "project": copied.project,
            "workflow": copied.workflow,
            "version_id": copied.version_id,
        },
        "version_count": read.version_count,
        "unreadable_reason": read.unreadable_reason,
    }


def _build_slimmer_facts(facts: WorkflowRead) -> list[WorkflowRead]:
    without_description = {key: value for key, value in facts.items() if key != "description"}
    without_description["description_omitted"] = True
    without_title = {key: value for key, value in without_description.items() if key != "title"}
    without_title["title_omitted"] = True
    return [facts, cast(WorkflowRead, without_description), cast(WorkflowRead, without_title)]


def _build_version_within_cap(
    cap: ResponseCap, project: str, workflow: str, row: dict[str, Any]
) -> dict[str, Any]:
    without_description = {key: value for key, value in row.items() if key != "description"}
    without_description["description_omitted"] = True
    without_title = {key: value for key, value in without_description.items() if key != "title"}
    without_title["title_omitted"] = True
    for candidate in (row, without_description, without_title):
        page = {"project": project, "name": workflow, "versions": [candidate]}
        if calculate_response_bytes(page) <= cap.max_bytes:
            return candidate
    return without_title


def _build_read_within_cap(
    cap: ResponseCap, facts: WorkflowRead, form: dict[str, Any] | None, code: str | None
) -> CallToolResult:
    if code is not None:
        with_code: WorkflowRead = {**facts, "form": form, "code": code}
        if calculate_response_bytes(with_code) <= cap.max_bytes:
            return build_result(with_code)
    variants = _build_slimmer_facts(facts)
    for slim in variants:
        whole: WorkflowRead = {**slim, "form": form}
        if code is not None:
            whole["code_omitted"] = True
        size = calculate_response_bytes(whole)
        if size <= cap.max_bytes:
            return build_result(whole)
    if form is None:
        raise WorkflowAnswerTooLargeError(facts["name"], size, cap.max_bytes)
    for slim in variants:
        outlined = _build_outlined_read(slim, form, code is not None)
        size = calculate_response_bytes(outlined)
        if size <= cap.max_bytes:
            return build_result(outlined)
    raise WorkflowAnswerTooLargeError(facts["name"], size, cap.max_bytes)


def _build_outlined_read(
    facts: WorkflowRead, form: dict[str, Any], code_omitted: bool
) -> WorkflowRead:
    outlined: WorkflowRead = {
        **facts,
        "form_omitted": True,
        "variables": form["variables"],
        "outline": [_build_outlined_node(place, node) for place, node in _iterate_nodes(form)],
    }
    if "functions" in form:
        outlined["functions"] = [_build_function_header(function) for function in form["functions"]]
    if code_omitted:
        outlined["code_omitted"] = True
    return outlined


def _build_node_answer(
    cap: ResponseCap,
    facts: WorkflowRead,
    form: dict[str, Any] | None,
    unreadable_reason: str | None,
    names: list[str],
) -> CallToolResult:
    if form is None:
        raise UnreadableFormError(facts["name"], unreadable_reason or "")
    by_id = {node["id"]: (place, node) for place, node in _iterate_nodes(form) if "id" in node}
    found = _find_named_nodes(facts["name"], by_id, names)
    variants = _build_slimmer_facts(facts)
    for placed in found:
        size = calculate_response_bytes({**variants[-1], "form_omitted": True, "nodes": [placed]})
        if size > cap.max_bytes:
            raise NodeTooLargeError(placed["node"]["id"], size, cap.max_bytes, facts["version_id"])
    for slim in variants:
        answer: WorkflowRead = {**slim, "form_omitted": True, "nodes": found}
        size = calculate_response_bytes(answer)
        if size <= cap.max_bytes:
            return build_result(answer)
    raise NodesTooLargeError(size, cap.max_bytes, facts["version_id"])


def _find_named_nodes(
    workflow: str, by_id: dict[str, tuple[str, dict[str, Any]]], names: list[str]
) -> list[PlacedNode]:
    placed: list[PlacedNode] = []
    for name in dict.fromkeys(names):
        if name not in by_id:
            raise NodeNotInWorkflowError(workflow, name)
        place, node = by_id[name]
        placed.append({"place": place, "node": node})
    return [
        entry
        for entry in placed
        if not any(entry["place"].startswith(f"{other['place']}.") for other in placed)
    ]


def _iterate_nodes(form: dict[str, Any]) -> Iterator[tuple[str, dict[str, Any]]]:
    for index, function in enumerate(form.get("functions", [])):
        yield from _iterate_block(function["steps"], f"functions.{index}.steps")
    yield from _iterate_block(form["steps"], "steps")


def _iterate_block(block: list[dict[str, Any]], place: str) -> Iterator[tuple[str, dict[str, Any]]]:
    for index, node in enumerate(block):
        node_place = f"{place}.{index}"
        yield node_place, node
        for branch in _BRANCHES:
            if branch in node:
                yield from _iterate_block(node[branch], f"{node_place}.{branch}")


def _build_outlined_node(place: str, node: dict[str, Any]) -> OutlinedNode:
    outlined: OutlinedNode = {"place": place, "kind": node["kind"]}
    for field in ("id", "step", "function"):
        if field in node:
            outlined[field] = node[field]
    return outlined


def _build_function_header(function: dict[str, Any]) -> FunctionHeader:
    return {
        "name": function["name"],
        "parameters": function["parameters"],
        "result": function["result"],
    }
