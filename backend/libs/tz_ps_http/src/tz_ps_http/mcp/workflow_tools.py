from __future__ import annotations

from collections.abc import Iterator
from typing import Annotated, Any, NotRequired, TypedDict

from mcp.server import MCPServer
from mcp.types import CallToolResult
from pydantic import Field
from tz_ps_datawarehouse import WorkflowRunFilter
from tz_ps_models import VersionId, WorkflowRecord, WorkflowRunRecord
from tz_ps_workflow import ProjectWorkflows

from tz_ps_conductor.dependencies import get_workflow_run_store
from tz_ps_http import schemas
from tz_ps_http.mcp.errors import (
    CheckTooLargeError,
    NodeNotInWorkflowError,
    NodesTooLargeError,
    NodeTooLargeError,
    OutlineTooLargeError,
    UnreadableFormError,
)
from tz_ps_http.mcp.tool_support import (
    READ_ONLY,
    ResponseCap,
    build_result,
    calculate_response_bytes,
    raise_refusals_as_tool_errors,
)
from tz_ps_http.schemas import MAX_PAGE_LIMIT
from tz_ps_http.segments import STORED_VERSION_PATTERN
from tz_ps_http.workflow_forms import WorkflowForm
from tz_ps_http.workflow_reads import build_workflow_check, read_stored_workflow

_BRANCHES = ("then", "otherwise", "body")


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


class WorkflowChecked(TypedDict):
    """``code`` is left out with ``code_omitted`` when the answer would be over the
    response cap."""

    code: NotRequired[str | None]
    code_omitted: NotRequired[bool]
    refusal: dict[str, Any] | None
    functions: list[dict[str, Any]] | None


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
            latest_by_name = {
                run.request.workflow_name: run
                for run in get_workflow_run_store().list(
                    WorkflowRunFilter(project=project, is_latest_of_each_workflow=True)
                )
            }
            listed = [
                _build_listed_workflow(record, latest_by_name.get(record.key.name))
                for record in sorted(workflows.list(), key=lambda record: record.key.name)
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
        then the form, which is answered as an ``outline`` of each node's place, kind, id
        and step or function (``form_omitted``), with the inputs and function headers.
        ``nodes`` names node ids whose entries, with every node inside them, are answered
        alone, each with its place; ``with_code`` is ignored beside it.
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
            return cap.build_page_within_cap(
                {"project": workflows.project, "name": workflow},
                "versions",
                versions,
                offset,
                limit,
            )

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
            without_code = WorkflowChecked(
                refusal=dumped["refusal"], functions=dumped["functions"], code_omitted=True
            )
            size = calculate_response_bytes(without_code)
            if size > cap.max_bytes:
                raise CheckTooLargeError(size, cap.max_bytes)
            return build_result(without_code)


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
        "variables": form["variables"],
        "outline": [_build_outlined_node(place, node) for place, node in _iterate_nodes(form)],
    }
    if "functions" in form:
        outlined["functions"] = [_build_function_header(function) for function in form["functions"]]
    if code is not None:
        outlined["code_omitted"] = True
    size = calculate_response_bytes(outlined)
    if size > cap.max_bytes:
        raise OutlineTooLargeError(facts["name"], size, cap.max_bytes)
    return build_result(outlined)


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
    size = calculate_response_bytes(answer)
    if size > cap.max_bytes:
        raise NodesTooLargeError(size, cap.max_bytes)
    return build_result(answer)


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
