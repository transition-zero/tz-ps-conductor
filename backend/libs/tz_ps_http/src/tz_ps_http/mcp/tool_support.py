from __future__ import annotations

from collections.abc import Iterator
from contextlib import contextmanager
from typing import NoReturn, TypedDict

from fastapi import Request
from mcp.server.mcpserver import Context
from mcp.server.mcpserver.exceptions import ToolError
from mcp.types import ToolAnnotations
from pydantic import ValidationError
from tz_ps_datawarehouse import (
    ComponentsChangeRefusedError,
    ImportNotFoundError,
    NetworkAlreadyExistsError,
    ProjectAlreadyExistsError,
    SeriesChangeRefusedError,
    VersionConflictError,
)
from tz_ps_models import ComponentType, ModelsError, VersionId
from tz_ps_ports import NetworkLoadError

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
from tz_ps_http.mcp.errors import McpError, StaleVersionError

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


def as_version_id(version_id: str | None) -> VersionId | None:
    return None if version_id is None else VersionId(version_id)


def get_declared_type(spellings: ComponentTypeSpellings, type_name: str) -> ComponentType:
    declared = spellings.find_declared_type(type_name)
    if declared is not None:
        return declared
    return spellings.get_component_type_by_url_token(type_name)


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
    # str() of a KeyError quotes its message.
    if isinstance(failure, KeyError) and failure.args and isinstance(failure.args[0], str):
        message = failure.args[0]
    else:
        message = str(failure)
    raise ToolError(message) from failure
