from __future__ import annotations

import json
import time
from collections.abc import Callable, Iterator, Mapping, Sequence
from contextlib import contextmanager
from dataclasses import dataclass
from typing import Any, NoReturn, TypedDict, TypeVar

import anyio
from fastapi import Request
from mcp.server.mcpserver import Context
from mcp.server.mcpserver.exceptions import ToolError
from mcp.types import CallToolResult, TextContent, ToolAnnotations
from pydantic import ValidationError
from tz_ps_datawarehouse import (
    ComponentsChangeRefusedError,
    EmptyIdempotencyKeyError,
    ExportNotFoundError,
    IdempotencyConflictError,
    IdempotencyKeyTooLongError,
    ImportNotFoundError,
    NetworkAlreadyExistsError,
    ProjectAlreadyExistsError,
    RunNotFoundError,
    RunValuesNotKeptError,
    SeriesChangeRefusedError,
    VersionConflictError,
    WorkflowAlreadyExistsError,
    WorkflowChangedError,
    WorkflowNotFoundError,
    WorkflowRunInProgressError,
    WorkflowRunNotFoundError,
)
from tz_ps_models import ComponentType, ModelsError, VersionId
from tz_ps_ports import NetworkLoadError
from tz_ps_runner import RunFinishedError, RunWritingResultsError
from tz_ps_workflow import (
    DuplicateStepNameError,
    EarlierOutputNotFoundError,
    EarlierRunNotEndedError,
    EarlierRunNotStoredError,
    EarlierRunOfAnotherWorkflowError,
    InvalidRunValuesError,
    LoopItemChangedError,
    ProjectWorkflows,
    StepKeyNotFoundError,
    StepOutputExpiredError,
    StepOutputNotKeptError,
    StepPackageBrokenError,
    StepPreviewNotFoundError,
    UnannouncedStepModuleError,
    UnknownStepError,
)

from tz_ps_conductor import (
    ConductorError,
    NetworkNotFoundError,
    Project,
    ProjectNotFoundError,
    VersionNotFoundError,
)
from tz_ps_conductor.component_type_spellings import ComponentTypeSpellings
from tz_ps_conductor.errors import ComponentEditRefusedError
from tz_ps_http.correlation import build_request_note
from tz_ps_http.errors import HttpError
from tz_ps_http.mcp.errors import (
    McpError,
    ResponseTooLargeError,
    StaleVersionError,
    StaleWorkflowVersionError,
    StorageTooSlowError,
    TooManyValuesError,
)
from tz_ps_http.problems import find_problem

READ_ONLY = ToolAnnotations(read_only_hint=True, open_world_hint=False)
CREATES = ToolAnnotations(
    read_only_hint=False, destructive_hint=False, idempotent_hint=False, open_world_hint=False
)
REPLACES = ToolAnnotations(
    read_only_hint=False, destructive_hint=True, idempotent_hint=True, open_world_hint=False
)
REMOVES = ToolAnnotations(
    read_only_hint=False, destructive_hint=True, idempotent_hint=False, open_world_hint=False
)
CANCELS = ToolAnnotations(
    read_only_hint=False, destructive_hint=True, idempotent_hint=True, open_world_hint=False
)

MAX_WAIT_SECONDS = 50.0
"""Under the 60 seconds after which the MCP clients tested so far give up on a call."""
MAX_FOLLOW_UP_SECONDS = 5.0
"""What a call may still read once its wait is over, inside those 60 seconds."""
_BYTES_FOR_EACH_VALUE = 20
"""At full precision a number is about 18 characters of JSON. Its separator and its share
of the page's own fields make 20."""
POLL_SECONDS = 0.5

_Read = TypeVar("_Read")

_REFUSALS = (
    McpError,
    ConductorError,
    ModelsError,
    HttpError,
    ValidationError,
    ProjectNotFoundError,
    NetworkNotFoundError,
    VersionNotFoundError,
    ImportNotFoundError,
    ProjectAlreadyExistsError,
    NetworkAlreadyExistsError,
    VersionConflictError,
    SeriesChangeRefusedError,
    ComponentsChangeRefusedError,
    FileNotFoundError,
    NetworkLoadError,
    RunNotFoundError,
    RunFinishedError,
    RunWritingResultsError,
    IdempotencyConflictError,
    EmptyIdempotencyKeyError,
    IdempotencyKeyTooLongError,
    RunValuesNotKeptError,
    ExportNotFoundError,
    WorkflowNotFoundError,
    WorkflowAlreadyExistsError,
    WorkflowChangedError,
    WorkflowRunInProgressError,
    UnannouncedStepModuleError,
    UnknownStepError,
    StepPackageBrokenError,
    DuplicateStepNameError,
    WorkflowRunNotFoundError,
    InvalidRunValuesError,
    StepKeyNotFoundError,
    EarlierRunNotEndedError,
    EarlierRunNotStoredError,
    EarlierRunOfAnotherWorkflowError,
    EarlierOutputNotFoundError,
    LoopItemChangedError,
    StepPreviewNotFoundError,
    StepOutputNotKeptError,
    StepOutputExpiredError,
)


class SavedVersion(TypedDict):
    project: str
    name: str
    version_id: str
    created: bool


def build_saved_version(
    project: str, name: str, version_id: VersionId, before: VersionId
) -> SavedVersion:
    return {
        "project": project,
        "name": name,
        "version_id": str(version_id),
        "created": version_id != before,
    }


def build_version_note(ctx: Context) -> str:
    try:
        request = ctx.request_context.request
    except ValueError:
        # A tool called outside a request, which FastMCP allows, carries no note either.
        return ""
    # An in-memory client sends no HTTP request, so its versions carry no note.
    return build_request_note(request) if isinstance(request, Request) else ""


def validate_current_version(owner: Project, network: str, expected: str) -> VersionId:
    """Every tool that changes a network takes the version its client last read, so a
    client cannot write over an edit made since, such as one in the UI. The write passes
    the answer on as well, so one landing between this read and the write is refused by
    the warehouse."""
    current = owner.get_network_record(network).version.version_id
    if VersionId(expected) != current:
        raise StaleVersionError(network, expected, str(current))
    return current


def validate_current_workflow_version(
    workflows: ProjectWorkflows, workflow: str, expected: str
) -> VersionId:
    current = workflows.get_record(workflow).version.version_id
    if VersionId(expected) != current:
        raise StaleWorkflowVersionError(workflow, expected, str(current))
    return current


def as_version_id(version_id: str | None) -> VersionId | None:
    return None if version_id is None else VersionId(version_id)


def get_declared_type(spellings: ComponentTypeSpellings, type_name: str) -> ComponentType:
    declared = spellings.find_declared_type(type_name)
    if declared is not None:
        return declared
    return spellings.get_component_type_by_url_token(type_name)


async def read_until_ended(
    read: Callable[[], _Read],
    has_ended: Callable[[_Read], bool],
    ctx: Context,
    wait_seconds: float,
    label: str | Callable[[_Read], str],
) -> _Read:
    """What ``read`` answers once ``has_ended`` holds or ``wait_seconds`` (at most
    ``MAX_WAIT_SECONDS``) pass, with progress sent meanwhile. The work it reads carries on
    whichever comes first.

    No read or progress send holds the call past its wait: one still running when the wait
    ends is left, and the read before it is the answer. The first read has the whole of
    ``MAX_WAIT_SECONDS``, since a call that waits for nothing still needs one answer."""
    bound = min(max(wait_seconds, 0.0), MAX_WAIT_SECONDS)
    started = time.monotonic()
    deadline = started + bound
    current = await read_within(MAX_WAIT_SECONDS, read)
    with anyio.move_on_after(deadline - time.monotonic()), raise_refusals_as_tool_errors():
        while not has_ended(current) and time.monotonic() < deadline:
            await ctx.report_progress(
                time.monotonic() - started,
                bound,
                label if isinstance(label, str) else label(current),
            )
            await anyio.sleep(POLL_SECONDS)
            current = await anyio.to_thread.run_sync(read, abandon_on_cancel=True)
    return current


async def read_within(seconds: float, read: Callable[[], _Read]) -> _Read:
    """What ``read`` answers from a worker thread. Once ``seconds`` pass the call is
    refused and the thread is left to finish, since nothing can stop a storage call."""
    with anyio.move_on_after(seconds), raise_refusals_as_tool_errors():
        return await anyio.to_thread.run_sync(read, abandon_on_cancel=True)
    _raise_tool_error(StorageTooSlowError(seconds))


def calculate_next_offset(offset: int, held: int, total: int) -> int | None:
    following = offset + held
    return following if following < total else None


def serialize_response(page: Any) -> str:
    return json.dumps(page, ensure_ascii=False, separators=(",", ":"))


def calculate_response_bytes(page: Any) -> int:
    return len(serialize_response(page).encode())


def build_result(page: Mapping[str, Any]) -> CallToolResult:
    """A capped tool answers through this, so the text a client reads is the text its cap
    measured. Left to the SDK, the text block is indented, which adds about a third."""
    return CallToolResult(
        content=[TextContent(type="text", text=serialize_response(page))],
        structured_content=dict(page),
    )


@dataclass(frozen=True)
class ResponseCap:
    """``max_bytes`` is ``mcp.max_response_bytes``: the most the text of one capped
    response holds."""

    max_bytes: int

    @property
    def max_values(self) -> int:
        """How many numbers one exact read holds, which fill ``max_bytes``."""
        return max(1, self.max_bytes // _BYTES_FOR_EACH_VALUE)

    def build_result_within_cap(
        self, build: Callable[[int], Mapping[str, Any]], count: int
    ) -> CallToolResult:
        """``build`` answers a page of that many rows. The page is sent with fewer rows
        until its text fits ``max_bytes``."""
        while True:
            page = build(count)
            size = calculate_response_bytes(page)
            if size <= self.max_bytes:
                return build_result(page)
            if count <= 1:
                raise ResponseTooLargeError(size, self.max_bytes)
            count = max(1, min(count - 1, count * self.max_bytes // size))

    def build_page_within_cap(
        self, facts: Mapping[str, Any], key: str, rows: Sequence[Any], offset: int, limit: int
    ) -> CallToolResult:
        """One page: at most ``limit`` of ``rows`` from ``offset``, under ``key`` and
        beside ``facts``. ``total`` counts every row."""
        listed = rows[offset : offset + limit]

        def build_page(count: int) -> dict[str, Any]:
            return {
                **facts,
                "total": len(rows),
                "offset": offset,
                "next_offset": calculate_next_offset(offset, min(count, len(listed)), len(rows)),
                key: listed[:count],
            }

        return self.build_result_within_cap(build_page, len(listed))

    def validate_value_count(self, rows: int, limit: int) -> None:
        """``rows`` is how many numbers each timestep of the window holds."""
        if rows * limit > self.max_values:
            raise TooManyValuesError(rows, limit, max(1, self.max_values // max(rows, 1)))


@contextmanager
def raise_refusals_as_tool_errors() -> Iterator[None]:
    try:
        yield
    except _REFUSALS as failure:
        _raise_tool_error(failure)


def _raise_tool_error(failure: Exception) -> NoReturn:
    if isinstance(failure, ComponentEditRefusedError):
        _raise_tool_error(failure.cause)
    if isinstance(failure, VersionConflictError) and failure.expected_import_id is None:
        raise ToolError(
            str(StaleVersionError(failure.key.name, str(failure.expected), str(failure.found)))
        ) from failure
    if isinstance(failure, WorkflowChangedError):
        raise ToolError(
            str(
                StaleWorkflowVersionError(
                    failure.key.name, str(failure.expected), str(failure.found)
                )
            )
        ) from failure
    if isinstance(failure, InvalidRunValuesError):
        raise ToolError(_build_run_values_message(failure)) from failure
    if isinstance(failure, StepOutputExpiredError):
        raise ToolError(
            f"{_build_problem_detail(failure)}; run the workflow again to read it"
        ) from failure
    if isinstance(failure, StepPreviewNotFoundError):
        raise ToolError(
            f"{failure}. get_workflow_run with with_nodes gives the status of each node, and "
            "list_workflow_run_steps the detail of each step."
        ) from failure
    if isinstance(failure, WorkflowRunInProgressError):
        raise ToolError(
            f"{failure} get_workflow_run follows it, and cancel_workflow_run stops it."
        ) from failure
    # str() of a KeyError quotes its message.
    if isinstance(failure, KeyError) and failure.args and isinstance(failure.args[0], str):
        message = failure.args[0]
    else:
        message = str(failure)
    raise ToolError(message) from failure


def _build_problem_detail(failure: Exception) -> str:
    problem = find_problem(failure)
    return str(failure) if problem is None else problem.detail(failure)


def _build_run_values_message(failure: InvalidRunValuesError) -> str:
    """The HTTP problem's detail holds only the count, so each value is named here, as its
    ``errors`` member names each one."""
    count = len(failure.failures)
    listed = "; ".join(f"{refused.variable!r}: {refused.message}" for refused in failure.failures)
    return f"the run values hold {count} problem{'' if count == 1 else 's'}: {listed}"
