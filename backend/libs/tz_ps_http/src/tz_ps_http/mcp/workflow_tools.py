from __future__ import annotations

from collections.abc import Iterator
from contextlib import contextmanager
from typing import Annotated, Any, NotRequired, TypedDict

from mcp.server import MCPServer
from mcp.server.mcpserver import Context
from mcp.types import CallToolResult
from pydantic import Field
from tz_ps_datawarehouse import WorkflowRunFilter
from tz_ps_models import StorableText, VersionId, WorkflowVersionInfo
from tz_ps_workflow import ProjectWorkflows, StoredWorkflow

from tz_ps_conductor.dependencies import get_workflow_run_store
from tz_ps_http import schemas
from tz_ps_http.errors import InvalidWorkflowError, UnreadableWorkflowError
from tz_ps_http.mcp.errors import (
    CurrentVersionRestoreError,
    FormNamesAnotherWorkflowError,
    NodeNotInWorkflowError,
    NodeTooLargeError,
    UnreadableFormError,
    WorkflowRefusedError,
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
    build_form_or_reason,
    build_stored_form_or_reason,
    build_workflow_check,
    build_workflow_list,
    read_stored_workflow,
    read_stored_workflows,
    run_and_locate_document_refusals,
)
from tz_ps_http.workflow_replay import build_workflow
from tz_ps_http.workflow_writes import copy_under_a_named_destination, read_the_copy_precondition

_BRANCHES = ("then", "otherwise", "body")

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


class WorkflowRead(TypedDict):
    """``form`` is null with ``unreadable_reason`` when the stored code does not read
    back, and is left out with ``form_omitted`` when ``outline`` or ``nodes`` answers in
    its place."""

    project: str
    name: str
    version_id: str
    version_number: int
    title: str
    description: str
    created_at: str
    restored_from: str | None
    copied_from: CopiedFrom | None
    version_count: int
    unreadable_reason: str | None
    form: NotRequired[dict[str, Any] | None]
    code: NotRequired[str]
    code_omitted: NotRequired[bool]
    form_omitted: NotRequired[bool]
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
    ``form_reason`` explains."""

    project: str
    name: str
    version_id: str
    version_number: int
    version_count: int
    title: str
    created_at: str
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
            ProjectWorkflows.get(project)
            latest_runs = get_workflow_run_store().list(
                WorkflowRunFilter(project=project, is_latest_of_each_workflow=True)
            )
            listed = build_workflow_list(read_stored_workflows(project), latest_runs)
            workflows = [
                _build_listed_workflow(workflow)
                for workflow in sorted(listed, key=lambda workflow: workflow.name)
                if workflow.version is not None
            ]
            return cap.build_page_within_cap(
                {"project": project}, "workflows", workflows, offset, limit
            )

    @server.tool(annotations=READ_ONLY)
    def get_workflow(
        project: str,
        workflow: str,
        version_id: Annotated[str, Field(pattern=STORED_VERSION_PATTERN)] | None = None,
        with_code: bool = False,
        nodes: list[str] | None = None,
    ) -> Annotated[CallToolResult, WorkflowRead]:
        """Read a stored workflow at ``version_id``, or at its current version: its
        version facts and its ``form``, the JSON an edit writes. Read
        conductor://workflows/guide for what the form's nodes and values mean.

        ``with_code`` adds ``code``, the Python module the version stores. When the
        answer would be over the response cap, ``code`` goes first (``code_omitted``),
        then the form, which is answered as an ``outline`` of each node's place, kind, id
        and step or function (``form_omitted``). ``nodes`` names node ids whose entries,
        with every node inside them, are answered alone, each with its place.
        """
        with raise_refusals_as_tool_errors():
            read = read_stored_workflow(
                ProjectWorkflows.get(project),
                workflow,
                VersionId.LATEST if version_id is None else VersionId(version_id),
            )
            facts = _build_workflow_facts(read)
            form = None if read.workflow is None else read.workflow.model_dump(mode="json")
            if nodes is not None:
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
            held = ProjectWorkflows.get(project).list_versions(workflow)
            versions = [
                schemas.build_stored_workflow_version(version).model_dump(mode="json")
                for version in held
            ]
            return cap.build_page_within_cap(
                {"project": project, "name": workflow}, "versions", versions, offset, limit
            )

    @server.tool(annotations=READ_ONLY)
    def check_workflow(project: str, form: WorkflowForm) -> schemas.WorkflowCheck:
        """Check a workflow's form without saving it: the ``code`` and ``functions`` a
        save would store, or the one ``refusal`` it would answer, with the step and
        parameter it belongs to. Writes nothing."""
        with raise_refusals_as_tool_errors():
            return build_workflow_check(ProjectWorkflows.get(project), form)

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
        history and its runs move, and a new version of ``expected_version_id`` under the
        new name goes on top. A workflow with a run in progress, or whose stored code does
        not read back into a form, is not renamed.
        """
        with raise_refusals_as_tool_errors(), _raise_check_refusals_as_unsaved():
            workflows = ProjectWorkflows.get(project)
            current = validate_current_workflow_version(workflows, workflow, expected_version_id)
            form, reason = build_form_or_reason(workflows, workflow, current)
            if form is None:
                raise UnreadableWorkflowError(workflow, reason or "")
            renamed = form.model_copy(update={"name": to_name})
            stored = run_and_locate_document_refusals(
                lambda: workflows.save(
                    build_workflow(renamed),
                    title=f"rename to {to_name}",
                    description=build_version_note(ctx),
                    expected_version_id=current,
                    moved_from=workflow,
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
        required and must still be current. The copy takes the source version's title
        unless ``title`` is given.
        """
        with raise_refusals_as_tool_errors():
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
            workflows = ProjectWorkflows.get(project)
            current = validate_current_workflow_version(workflows, workflow, expected_version_id)
            if VersionId(version_id) == current:
                raise CurrentVersionRestoreError(workflow, version_id)
            record = workflows.restore_version(
                workflow, VersionId(version_id), expected_version_id=current, title=title
            )
        facts = _build_write_facts(project, record.key.name, record.version, record.version_count)
        return build_result({**facts, "form_omitted": True})


@contextmanager
def _raise_check_refusals_as_unsaved() -> Iterator[None]:
    try:
        yield
    except InvalidWorkflowError as refusal:
        raise WorkflowRefusedError(
            refusal.location, str(refusal), refusal.step_id, refusal.parameter
        ) from refusal


def _build_write_answer(cap: ResponseCap, project: str, stored: StoredWorkflow) -> CallToolResult:
    """The version is stored by now, so nothing here may turn it into an error: a form
    over the cap, or one that does not convert, is left out instead."""
    facts = _build_write_facts(project, stored.key.name, stored.version, stored.version_count)
    form, reason = build_stored_form_or_reason(stored)
    if form is None:
        return build_result({**facts, "form_omitted": True, "form_reason": reason or ""})
    whole: WorkflowWrite = {**facts, "form": form.model_dump(mode="json")}
    if calculate_response_bytes(whole) <= cap.max_bytes:
        return build_result(whole)
    return build_result({**facts, "form_omitted": True})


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


def _build_listed_workflow(workflow: schemas.Workflow) -> ListedWorkflow:
    version = workflow.version
    assert version is not None  # the listing keeps stored workflows alone
    latest = workflow.latest_run
    return {
        "name": workflow.name,
        "version_id": version.version_id,
        "version_number": version.version_number,
        "updated_at": version.created_at.isoformat(),
        "latest_run": None if latest is None else {"run_id": latest.id, "status": latest.status},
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


def _build_read_within_cap(
    cap: ResponseCap, facts: WorkflowRead, form: dict[str, Any] | None, code: str | None
) -> CallToolResult:
    whole: WorkflowRead = {**facts, "form": form}
    if code is not None:
        with_code: WorkflowRead = {**whole, "code": code}
        if calculate_response_bytes(with_code) <= cap.max_bytes:
            return build_result(with_code)
        whole["code_omitted"] = True
    if form is None or calculate_response_bytes(whole) <= cap.max_bytes:
        return cap.build_result_within_cap(lambda _count: whole, 1)
    outlined: WorkflowRead = {
        **facts,
        "form_omitted": True,
        "outline": [_build_outlined_node(place, node) for place, node in _iterate_nodes(form)],
    }
    if code is not None:
        outlined["code_omitted"] = True
    return cap.build_result_within_cap(lambda _count: outlined, 1)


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
    found: list[PlacedNode] = []
    for name in names:
        if name not in by_id:
            raise NodeNotInWorkflowError(facts["name"], name)
        place, node = by_id[name]
        found.append({"place": place, "node": node})
    for placed in found:
        size = calculate_response_bytes({**facts, "form_omitted": True, "nodes": [placed]})
        if size > cap.max_bytes:
            raise NodeTooLargeError(placed["node"]["id"], size, cap.max_bytes)
    answer: WorkflowRead = {**facts, "form_omitted": True, "nodes": found}
    return cap.build_result_within_cap(lambda _count: answer, 1)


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
