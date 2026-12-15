"""The events the server sends to Userpilot, and the closed sets their fields take.

Every field is an enum member, a bool or a bounded integer, and no field carries a tool
argument, a tool result or the text of an exception.
``docs/specs/2026-12-15-mcp-usage-events-design.md`` is the design.
"""

from __future__ import annotations

from collections.abc import Iterable, Iterator
from enum import StrEnum
from typing import Annotated, Any, cast

from mcp.server.mcpserver.exceptions import ToolError, UnexpectedToolError
from pydantic import BaseModel, ConfigDict, Field, create_model
from tz_ps_datawarehouse import (
    ExportNotFoundError,
    ImportNotFoundError,
    RunNotFoundError,
    VersionConflictError,
)

from tz_ps_conductor import (
    ComponentNotFoundError,
    NetworkNotFoundError,
    ProjectNotFoundError,
    SeriesNotFoundError,
    VersionNotFoundError,
)
from tz_ps_conductor.errors import SeriesFileComponentNotFoundError
from tz_ps_http.mcp.errors import (
    ConstraintNotFoundError,
    ConstraintRowsNotFoundError,
    ConstraintToRemoveNotFoundError,
    LogAttemptNotFoundError,
    NoRoomForLogError,
    ResponseTooLargeError,
    StaleVersionError,
    StorageTooSlowError,
    TooManyConstraintRowsError,
    TooManyValuesError,
)

MAX_MILLISECONDS = 600_000
"""Over the 60 seconds after which every MCP client tested so far gives up on a call, so a
longer measurement is a clock that moved, not a call."""

_STRICT = ConfigDict(extra="forbid", frozen=True)


class UsageEventName(StrEnum):
    SESSION_STARTED = "mcp_session_started"
    TOOL_CALLED = "mcp_tool_called"


class McpClient(StrEnum):
    CLAUDE = "claude"
    CURSOR = "cursor"
    VSCODE = "vscode"
    OTHER = "other"


class ErrorKind(StrEnum):
    NONE = "none"
    NOT_FOUND = "not_found"
    STALE_VERSION = "stale_version"
    REFUSED = "refused"
    TOO_LARGE = "too_large"
    TOO_SLOW = "too_slow"
    UNEXPECTED = "unexpected"


class SizeBucket(StrEnum):
    UNDER_1K = "under_1k"
    UNDER_10K = "under_10k"
    UNDER_100K = "under_100k"
    OVER_100K = "over_100k"


# Read in order: the first marker a name holds decides.
_CLIENT_BY_MARKER = (
    ("claude", McpClient.CLAUDE),
    ("cursor", McpClient.CURSOR),
    ("vscode", McpClient.VSCODE),
    ("visual studio code", McpClient.VSCODE),
    ("vs code", McpClient.VSCODE),
)

# Read in order: the first row whose classes the refusal is an instance of decides. A
# refusal no row names is ErrorKind.REFUSED, because every refusal the tools raise passes
# through raise_refusals_as_tool_errors.
_KIND_BY_CLASSES: tuple[tuple[ErrorKind, tuple[type[BaseException], ...]], ...] = (
    (
        ErrorKind.NOT_FOUND,
        (
            ProjectNotFoundError,
            NetworkNotFoundError,
            VersionNotFoundError,
            ComponentNotFoundError,
            SeriesNotFoundError,
            SeriesFileComponentNotFoundError,
            ImportNotFoundError,
            ExportNotFoundError,
            RunNotFoundError,
            ConstraintNotFoundError,
            ConstraintRowsNotFoundError,
            ConstraintToRemoveNotFoundError,
            LogAttemptNotFoundError,
            FileNotFoundError,
        ),
    ),
    (ErrorKind.STALE_VERSION, (StaleVersionError, VersionConflictError)),
    (
        ErrorKind.TOO_LARGE,
        (ResponseTooLargeError, TooManyValuesError, TooManyConstraintRowsError, NoRoomForLogError),
    ),
    (ErrorKind.TOO_SLOW, (StorageTooSlowError,)),
)

_MOST_CAUSES = 8

_SIZE_BY_CEILING = (
    (1_000, SizeBucket.UNDER_1K),
    (10_000, SizeBucket.UNDER_10K),
    (100_000, SizeBucket.UNDER_100K),
)


class SessionStarted(BaseModel):
    model_config = _STRICT

    client: McpClient


def build_tool_name_choice(tool_names: Iterable[str]) -> type[StrEnum]:
    """The registered tool names as a closed set, so no caller's string reaches a
    payload."""
    return cast("type[StrEnum]", StrEnum("ToolName", {name: name for name in sorted(tool_names)}))


def build_tool_called_model(tool_names: Iterable[str]) -> type[BaseModel]:
    """``mcp_tool_called``, whose ``tool`` takes only one of ``tool_names``."""
    return create_model(
        "ToolCalled",
        __config__=_STRICT,
        tool=(build_tool_name_choice(tool_names), ...),
        client=(McpClient, ...),
        succeeded=(bool, ...),
        error_kind=(ErrorKind, ...),
        milliseconds=(Annotated[int, Field(ge=0, le=MAX_MILLISECONDS)], ...),
        size=(SizeBucket, ...),
    )


def normalise_client(name: str | None) -> McpClient:
    """``name`` is the client's own name or its ``User-Agent``; the answer is one of four
    values, whatever it holds."""
    lowered = (name or "").lower()
    for marker, client in _CLIENT_BY_MARKER:
        if marker in lowered:
            return client
    return McpClient.OTHER


def build_error_kind(failure: BaseException) -> ErrorKind:
    """A refusal is raised as ``ToolError`` from the error that caused it, and the SDK wraps
    that in a ``ToolError`` of its own, so the whole chain of causes is read. Anything that
    is no refusal at all is a fault of this server, whatever it holds."""
    if isinstance(failure, UnexpectedToolError) or not isinstance(failure, ToolError):
        return ErrorKind.UNEXPECTED
    for cause in _iterate_causes(failure):
        for kind, classes in _KIND_BY_CLASSES:
            if isinstance(cause, classes):
                return kind
    return ErrorKind.REFUSED


def _iterate_causes(failure: BaseException) -> Iterator[BaseException]:
    """Bounded, because a cause that names itself would otherwise never end."""
    current: BaseException | None = failure
    for _ in range(_MOST_CAUSES):
        if current is None:
            return
        yield current
        current = current.__cause__


def build_size_bucket(size_bytes: int) -> SizeBucket:
    for ceiling, bucket in _SIZE_BY_CEILING:
        if size_bytes < ceiling:
            return bucket
    return SizeBucket.OVER_100K


def calculate_milliseconds(seconds: float) -> int:
    return min(max(int(seconds * 1_000), 0), MAX_MILLISECONDS)


def build_metadata(event: BaseModel) -> dict[str, Any]:
    """Flat, and every value a string, a number or a bool: Userpilot takes no nested
    object and no array."""
    return {
        name: value.value if isinstance(value, StrEnum) else value
        for name, value in event.model_dump().items()
    }
