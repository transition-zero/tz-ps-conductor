from __future__ import annotations

import json
import time
from collections.abc import Callable, Iterator, Mapping, Sequence
from contextlib import contextmanager
from dataclasses import dataclass
from typing import Any, NamedTuple, NoReturn, TypedDict, TypeVar, override

import anyio
from fastapi import Request
from mcp.server import MCPServer
from mcp.server.mcpserver import Context
from mcp.server.mcpserver.exceptions import ToolError, UnexpectedToolError
from mcp.types import CallToolResult, Icon, InputRequiredResult, TextContent, ToolAnnotations
from pydantic import ValidationError
from tz_ps_datawarehouse import (
    ComponentsChangeRefusedError,
    EmptyIdempotencyKeyError,
    ExportNotFoundError,
    IdempotencyConflictError,
    ImportNotFoundError,
    NetworkAlreadyExistsError,
    NetworkRenameNotSupportedError,
    ProjectAlreadyExistsError,
    RunNotFoundError,
    RunValuesNotKeptError,
    SeriesChangeRefusedError,
    VersionConflictError,
)
from tz_ps_models import ComponentType, ModelsError, VersionId, VersionInfo
from tz_ps_ports import NetworkLoadError
from tz_ps_runner import RunFinishedError, RunWritingResultsError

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
    StorageTooSlowError,
    TooManyValuesError,
)
from tz_ps_http.mcp.usage_recorder import ToolCallTimer, UsageRecorder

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
RENAMES = ToolAnnotations(
    read_only_hint=False, destructive_hint=False, idempotent_hint=False, open_world_hint=False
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
_NAMED_SERIES_REFUSALS = 10
_VALUE_ERROR_PREFIX = "Value error, "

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
    NetworkRenameNotSupportedError,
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
    RunValuesNotKeptError,
    ExportNotFoundError,
)


class RefusalServer(MCPServer):
    """``tool_names`` holds every registered tool, so a caller of the usage recorder can
    tell a tool the registry holds from a name the client invented. ``usage_recorder`` is
    set once the tools are registered, because the recorder takes those names; None sends
    no usage event."""

    def __init__(self, *args: Any, **kwargs: Any) -> None:
        # Before the base build, which adds each extension's own tools through add_tool.
        self.tool_names: set[str] = set()
        self.usage_recorder: UsageRecorder | None = None
        super().__init__(*args, **kwargs)

    @override
    def add_tool(
        self,
        fn: Callable[..., Any],
        name: str | None = None,
        title: str | None = None,
        description: str | None = None,
        annotations: ToolAnnotations | None = None,
        icons: list[Icon] | None = None,
        meta: dict[str, Any] | None = None,
        structured_output: bool | None = None,
    ) -> None:
        """``MCPServer.list_tools`` is a coroutine, so this is the one way to read the
        registry from the synchronous build. The SDK names a tool for its function where
        ``name`` is None."""
        super().add_tool(
            fn,
            name=name,
            title=title,
            description=description,
            annotations=annotations,
            icons=icons,
            meta=meta,
            structured_output=structured_output,
        )
        self.tool_names.add(name or fn.__name__)

    @override
    async def call_tool(
        self, name: str, arguments: dict[str, Any], context: Context[Any, Any] | None = None
    ) -> CallToolResult | InputRequiredResult:
        record = ToolCallTimer(self.usage_recorder, name, context)
        try:
            answered = await self._run_tool_with_readable_refusals(name, arguments, context)
        except Exception as failure:
            record.record_failure(failure)
            raise
        if isinstance(answered, CallToolResult):
            # An elicitation answers the call again, and that call records its own event.
            record.record_result(answered)
        return answered

    async def _run_tool_with_readable_refusals(
        self, name: str, arguments: dict[str, Any], context: Context[Any, Any] | None
    ) -> CallToolResult | InputRequiredResult:
        """The SDK answers a call its schema refuses with pydantic's own report, which
        names a model no client sent, repeats the input and links to pydantic's site."""
        try:
            return await super().call_tool(name, arguments, context)
        except ToolError as refused:
            cause = refused.__cause__
            if isinstance(refused, UnexpectedToolError) or not isinstance(cause, ValidationError):
                raise
            # The SDK logs the field names of a refusal whose cause is a ValidationError.
            raise ToolError(
                f"Error executing tool {name}: {build_validation_text(cause)}"
            ) from cause


def build_validation_text(failure: ValidationError) -> str:
    """Each failure as its argument and what that argument takes. A sentence that starts
    with its argument's name stands alone."""
    return "; ".join(
        _build_failure_text(error)
        for error in failure.errors(include_url=False, include_input=False, include_context=False)
    )


def _build_failure_text(error: Mapping[str, Any]) -> str:
    message = str(error["msg"]).removeprefix(_VALUE_ERROR_PREFIX)
    location = [str(part) for part in error["loc"]]
    if not location or message.startswith(f"{location[-1]} "):
        return message
    return f"{'.'.join(location)}: {message}"


class NamedVersion(TypedDict):
    """``version_number`` and ``version_title`` are how Conductor's UI names the version.
    ``version_number_is_shared`` says another version of the network holds the same
    number, as two versions saved on one parent do."""

    version_id: str
    version_number: int
    version_title: str
    version_number_is_shared: bool


class NamedSource(NamedVersion):
    project: str
    name: str


class SavedVersion(NamedSource):
    created: bool


class VersionName(NamedTuple):
    """Every part is None for a version that no read reaches."""

    number: int | None
    title: str | None
    number_is_shared: bool | None


def build_named_version(info: VersionInfo, history: Sequence[VersionInfo]) -> NamedVersion:
    """``history`` is every version of the network that ``info`` is a version of."""
    return {
        "version_id": str(info.version_id),
        "version_number": info.version_number,
        "version_title": info.title,
        "version_number_is_shared": is_version_number_shared(info, history),
    }


def is_version_number_shared(info: VersionInfo, history: Sequence[VersionInfo]) -> bool:
    return any(
        other.version_number == info.version_number and other.version_id != info.version_id
        for other in history
    )


def build_named_source(owner: Project, network: str, version: VersionInfo) -> NamedSource:
    return {
        "project": owner.name,
        "name": network,
        **build_named_version(version, owner.list_versions(network)),
    }


def build_version_name(
    history: Sequence[VersionInfo],
    version_id: VersionId | None,
    is_the_version: Callable[[VersionInfo], bool] = lambda _: True,
) -> VersionName:
    """``is_the_version`` tells the version a record names from one of a network created
    again under its name, because a PostgreSQL warehouse gives the new network the version
    ids of the network before it."""
    info = next((info for info in history if info.version_id == version_id), None)
    if info is None or not is_the_version(info):
        return VersionName(None, None, None)
    return VersionName(info.version_number, info.title, is_version_number_shared(info, history))


def list_versions_if_held(project: str, network: str) -> list[VersionInfo]:
    """Empty when the names reach no network: a run, an import and an export each keep the
    names they started under, and a rename or a delete moves the network on."""
    try:
        return Project.get(project).list_versions(network)
    except (ProjectNotFoundError, NetworkNotFoundError):
        return []


def build_saved_version(
    owner: Project,
    network: str,
    saved: VersionInfo,
    before: VersionId,
    history: Sequence[VersionInfo],
) -> SavedVersion:
    return {
        "project": owner.name,
        "name": network,
        **build_named_version(saved, history),
        "created": saved.version_id != before,
    }


def build_version_description(ctx: Context, description: str) -> str:
    return description if description.strip() else build_version_note(ctx)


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
    label: str,
) -> _Read:
    """What ``read`` answers once ``has_ended`` holds or ``wait_seconds`` (at most
    ``MAX_WAIT_SECONDS``) pass, with progress sent meanwhile. The work it reads carries on
    whichever comes first.

    No read holds the call past its wait: a later read still running when the wait ends
    is left, and the read before it is the answer. The first read has the whole of
    ``MAX_WAIT_SECONDS``, since a call that waits for nothing still needs one answer."""
    bound = min(max(wait_seconds, 0.0), MAX_WAIT_SECONDS)
    started = time.monotonic()
    current = await read_within(MAX_WAIT_SECONDS, read)
    while True:
        elapsed = time.monotonic() - started
        if has_ended(current) or elapsed >= bound:
            return current
        await ctx.report_progress(elapsed, bound, label)
        with anyio.move_on_after(bound - elapsed), raise_refusals_as_tool_errors():
            await anyio.sleep(POLL_SECONDS)
            current = await anyio.to_thread.run_sync(read, abandon_on_cancel=True)


async def read_within(seconds: float, read: Callable[[], _Read]) -> _Read:
    """What ``read`` answers from a worker thread. Once ``seconds`` pass the call is
    refused and the thread is left to finish, since nothing can stop a storage call."""
    with anyio.move_on_after(seconds), raise_refusals_as_tool_errors():
        return await anyio.to_thread.run_sync(read, abandon_on_cancel=True)
    _raise_tool_error(StorageTooSlowError(seconds))


def calculate_next_offset(offset: int, held: int, total: int) -> int | None:
    following = offset + held
    return following if following < total else None


def serialize_response(page: Mapping[str, Any]) -> str:
    return json.dumps(page, ensure_ascii=False, separators=(",", ":"))


def calculate_response_bytes(page: Mapping[str, Any]) -> int:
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
        self,
        facts: Mapping[str, Any],
        key: str,
        rows: Sequence[Any],
        offset: int,
        limit: int,
        build_row: Callable[[Any], Any] | None = None,
    ) -> CallToolResult:
        """One page: at most ``limit`` of ``rows`` from ``offset``, under ``key`` and
        beside ``facts``. ``total`` counts every row. ``build_row`` turns each row of the
        page, and no other row, into what the page answers."""
        listed = rows[offset : offset + limit]
        if build_row is not None:
            listed = [build_row(row) for row in listed]
        return self.build_read_page_within_cap(facts, key, listed, offset, len(rows))

    def build_read_page_within_cap(
        self, facts: Mapping[str, Any], key: str, listed: Sequence[Any], offset: int, total: int
    ) -> CallToolResult:
        """As ``build_page_within_cap``, for a caller whose source took the page:
        ``listed`` is the rows from ``offset`` of ``total``."""

        def build_page(count: int) -> dict[str, Any]:
            return {
                **facts,
                "total": total,
                "offset": offset,
                "next_offset": calculate_next_offset(offset, min(count, len(listed)), total),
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
    raise ToolError(_build_refusal_text(failure)) from failure


def _build_refusal_text(failure: Exception) -> str:
    if isinstance(failure, ValidationError):
        return build_validation_text(failure)
    if isinstance(failure, SeriesChangeRefusedError):
        return _build_series_refusal_text(failure)
    # str() of a KeyError quotes its message.
    if isinstance(failure, KeyError) and failure.args and isinstance(failure.args[0], str):
        return failure.args[0]
    return str(failure)


def _build_series_refusal_text(failure: SeriesChangeRefusedError) -> str:
    """The error's own message names the count alone. A change can refuse thousands of
    series, so this names the first few causes and counts the rest."""
    named = failure.refused[:_NAMED_SERIES_REFUSALS]
    causes = "; ".join(f"{refused.identifier}: {refused.reason}" for refused in named)
    left = len(failure.refused) - len(named)
    return f"{failure}: {causes}" + (f"; and {left:,} more" if left else "")
