"""The tools call ``Project`` in this process, so the server has to run inside the
process that holds the storage root."""

from __future__ import annotations

import time
from collections.abc import Callable, Iterator
from contextlib import contextmanager
from dataclasses import dataclass
from enum import StrEnum
from pathlib import Path
from typing import Annotated, Any, NoReturn, TypedDict, TypeVar, cast

import anyio
from fastapi import Request
from mcp.server import MCPServer
from mcp.server.mcpserver import Context
from mcp.server.mcpserver.exceptions import ToolError
from mcp.types import ToolAnnotations
from pydantic import Field, ValidationError
from tz_ps_datawarehouse import (
    ComponentsChangeRefusedError,
    ImportNotFoundError,
    NetworkAlreadyExistsError,
    ProjectAlreadyExistsError,
    SeriesChangeRefusedError,
    VersionConflictError,
)
from tz_ps_models import (
    ComponentType,
    ExtendedFloat,
    Framework,
    ImportStatus,
    ModelsError,
    NetworkImport,
    NetworkRecord,
    ProjectRecord,
    VersionId,
)
from tz_ps_ports import NetworkLoadError

from tz_ps_conductor import (
    ConductorError,
    Network,
    NetworkNotFoundError,
    Project,
    ProjectFactory,
    ProjectNotFoundError,
    VersionNotFoundError,
)
from tz_ps_conductor.component_edits import ComponentEdit, ComponentEditKind
from tz_ps_conductor.component_type_spellings import ComponentTypeSpellings
from tz_ps_conductor.dependencies import (
    get_import_executor,
    get_import_staging_space,
    get_import_store,
    get_network_file_formats,
)
from tz_ps_conductor.network_file_formats import can_import_over_http
from tz_ps_conductor.network_imports import NetworkImports
from tz_ps_http.component_checks import (
    list_numbers_json_cannot_carry,
    validate_component_name,
    validate_no_series,
)
from tz_ps_http.correlation import build_request_note
from tz_ps_http.errors import HttpError
from tz_ps_http.mcp.errors import (
    DuplicateSeriesError,
    EmptySeriesError,
    McpError,
    UnknownImportFileTypeError,
    UnreadableImportFileError,
)
from tz_ps_http.mcp.paths import validate_path_in_folder
from tz_ps_http.mcp.time_axis import TimeCsv, TimeSpan, read_timesteps

SERVER_NAME = "TZ Power System Conductor"
MAX_IMPORT_WAIT_SECONDS = 50.0
"""Under the 60 seconds after which the MCP clients tested so far give up on a call."""
_IMPORT_POLL_SECONDS = 0.5
_FILE_CHUNK_BYTES = 1 << 20
_FOLLOW_UP = (
    "The network has no components. Set its timesteps, then add components, a bus "
    "before any load, generator or line that names it."
)
_FOLLOW_UP_READY = (
    "The network has no components. Add components, a bus "
    "before any load, generator or line that names it."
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
_ENDED_IMPORTS = frozenset({ImportStatus.SUCCEEDED, ImportStatus.FAILED, ImportStatus.CANCELLED})
_READ_ONLY = ToolAnnotations(read_only_hint=True, open_world_hint=False)
_CREATES = ToolAnnotations(
    read_only_hint=False, destructive_hint=False, idempotent_hint=False, open_world_hint=False
)
_REPLACES = ToolAnnotations(
    read_only_hint=False, destructive_hint=True, idempotent_hint=True, open_world_hint=False
)


@dataclass(frozen=True)
class McpSettings:
    """``import_folder`` is the one folder a tool reads a file from."""

    import_folder: Path


class ListedNetwork(TypedDict):
    name: str
    framework: str
    version_id: str
    created_at: str
    description: str
    timestep_count: int
    component_counts: dict[str, int]


class ListedProject(TypedDict):
    name: str
    description: str
    networks: list[ListedNetwork]


class NetworkListing(TypedDict):
    projects: list[ListedProject]


class ProjectSummary(TypedDict):
    name: str
    description: str
    created_at: str
    network_count: int


class ProjectList(TypedDict):
    projects: list[ProjectSummary]


class NetworkFacts(ListedNetwork):
    project: str


class CreatedProject(TypedDict):
    name: str
    description: str
    created_at: str


class CreatedNetwork(NetworkFacts):
    follow_up: str


class CopiedNetwork(NetworkFacts):
    source_project: str
    source_name: str
    source_version_id: str


class SavedVersion(TypedDict):
    project: str
    name: str
    version_id: str
    created: bool


class ComponentToAdd(TypedDict):
    type: str
    name: str
    attributes: dict[str, Any]


class SeriesToWrite(TypedDict):
    type: str
    attribute: str
    component: str
    values: list[ExtendedFloat] | None


class ImportState(TypedDict):
    import_id: str
    status: str
    project: str
    name: str
    version_id: str | None
    failure_reason: str | None
    detail: str | None


def build_mcp_server(settings: McpSettings) -> MCPServer:
    server = MCPServer(SERVER_NAME, instructions=_build_instructions(settings))
    frameworks = cast(
        "type[StrEnum]",
        StrEnum("FrameworkName", {name: name for name in Framework.list_framework_names()}),
    )
    takes_framework = _build_framework_choice(frameworks)

    @server.tool(annotations=_READ_ONLY)
    def list_networks(project: str | None = None, network: str | None = None) -> NetworkListing:
        """List the projects and the networks in each, with no values.

        ``project`` and ``network`` each keep only the names that hold the text, in any
        case. A project with no network that matches ``network`` is left out.
        """
        return {"projects": _list_projects(project, network)}

    @server.tool(annotations=_READ_ONLY)
    def list_projects() -> ProjectList:
        """List the projects, with how many networks each holds and none of those networks.

        list_networks lists the networks.
        """
        factory = Project.build_default_factory()
        with _raise_refusals_as_tool_errors():
            projects = [_build_project_summary(record) for record in _list_records(factory)]
        return {"projects": projects}

    @server.tool(annotations=_READ_ONLY)
    def get_network(project: str, network: str, version_id: str | None = None) -> NetworkFacts:
        """Read one network's facts, with no values: the same facts as its list_networks
        entry, plus its project.

        ``project`` and ``network`` are exact names. ``version_id`` omitted reads the
        current version.
        """
        try:
            record = (
                Project.build_default_factory()
                .get(project)
                .get_network_record(
                    network, version_id=None if version_id is None else VersionId(version_id)
                )
            )
        except (ProjectNotFoundError, NetworkNotFoundError, VersionNotFoundError) as exc:
            raise ToolError(str(exc)) from exc
        return {"project": record.key.project, **_build_listed_network(record)}

    @server.tool(annotations=_CREATES)
    def create_project(name: str, description: str = "") -> CreatedProject:
        """Create a project.

        ``name`` is its identity. It must be non-empty, must not be ``_unassigned``,
        and must not contain ``/``, ``?`` or ``#``. A name already in use fails and
        writes nothing.
        """
        with _raise_refusals_as_tool_errors():
            project = Project.create(name, description)
        return {
            "name": project.name,
            "description": project.description,
            "created_at": project.created_at.isoformat(),
        }

    @server.tool(annotations=_CREATES)
    @takes_framework
    def create_network(
        ctx: Context,
        project: str,
        name: str,
        framework: str,
        description: str = "",
        timesteps: list[str] | None = None,
        span: TimeSpan | None = None,
        csv: TimeCsv | None = None,
    ) -> CreatedNetwork:
        """Create a network with no components, saved as version 1.

        ``project`` must already exist. ``name`` is the new network's identity in that
        project and must be free. Pass one time axis, or none: ``timesteps`` are the
        labels themselves, ``span`` defines them from a start, a length or an end, and a
        step, and ``csv`` reads them from one column of a CSV file in the import folder.
        A refusal writes nothing.
        """
        with _raise_refusals_as_tool_errors():
            labels = read_timesteps(timesteps, span, csv, allowed_folder=settings.import_folder)
            owner = Project.get(project)
            created = Network(name=name, framework=framework)
            if labels is not None:
                created.timesteps = labels
            created.description = description
            saved = owner.save_network(
                created, title="create network", description=_build_version_note(ctx)
            )
            record = owner.get_network_record(name, version_id=saved.version_id)
        return {
            "project": owner.name,
            **_build_listed_network(record),
            "follow_up": _FOLLOW_UP if labels is None else _FOLLOW_UP_READY,
        }

    @server.tool(annotations=_CREATES)
    def copy_network(
        ctx: Context,
        project: str,
        name: str,
        to_name: str,
        to_project: str | None = None,
        version_id: str | None = None,
        title: str | None = None,
        description: str = "",
    ) -> CopiedNetwork:
        """Copy one version of a network as version 1 of a new network.

        ``version_id`` omitted copies the current version. ``to_project`` defaults to
        ``project``. The copy holds no results, and its first version names the source.
        A missing project or network, or a ``to_name`` already in use, fails and
        writes nothing.
        """
        destination = project if to_project is None else to_project
        held = None if version_id is None else VersionId(version_id)
        with _raise_refusals_as_tool_errors():
            owner = Project.get(project)
            source = owner.get_network_record(name, version_id=held)
            saved = owner.copy_network(
                name,
                to_project=destination,
                to_name=to_name,
                version_id=source.version.version_id,
                title=title,
                description=description if description.strip() else _build_version_note(ctx),
            )
            record = Project.get(destination).get_network_record(
                to_name, version_id=saved.version_id
            )
        return {
            "project": record.key.project,
            **_build_listed_network(record),
            "source_project": project,
            "source_name": name,
            "source_version_id": str(source.version.version_id),
        }

    @server.tool(annotations=_REPLACES)
    def set_timesteps(
        ctx: Context,
        project: str,
        network: str,
        timesteps: list[str] | None = None,
        span: TimeSpan | None = None,
        csv: TimeCsv | None = None,
    ) -> SavedVersion:
        """Replace a network's time axis, as a new version.

        Pass exactly one of ``timesteps``, ``span`` or ``csv``, as for create_network.
        The axis can change only while the network holds no series; write the series
        after it. An axis the network already holds writes nothing.
        """
        with _raise_refusals_as_tool_errors():
            labels = read_timesteps(timesteps, span, csv, allowed_folder=settings.import_folder)
            if labels is None:
                raise McpError("Pass one time axis: timesteps, a span, or a csv.")
            owner = Project.get(project)
            before = owner.get_network_record(network).version.version_id
            saved = owner.update_timesteps(
                network, labels, title="set timesteps", description=_build_version_note(ctx)
            )
        return _build_saved_version(owner.name, network, saved.version_id, before)

    @server.tool(annotations=_CREATES)
    def add_components(
        ctx: Context, project: str, network: str, components: list[ComponentToAdd]
    ) -> SavedVersion:
        """Add a batch of components to a network, saved as one version.

        Each component names its ``type`` (``Bus``, ``Generator``, or the plural URL
        form such as ``generators``), a ``name`` free in that type, and the static
        ``attributes`` to set. A series goes through write_series once the component
        exists. A refusal of any component writes none of them.
        """
        with _raise_refusals_as_tool_errors():
            owner = Project.get(project)
            record = owner.get_network_record(network)
            spellings = ComponentTypeSpellings.build_for_framework(record.framework_name)
            edits = [_build_create(spellings, component) for component in components]
            saved = owner.update_components_from_edits(
                network,
                edits,
                title=f"add {len(components)} component(s)",
                description=_build_version_note(ctx),
            )
        return _build_saved_version(
            owner.name, network, saved.version_id, record.version.version_id
        )

    def _build_create(
        spellings: ComponentTypeSpellings, component: ComponentToAdd
    ) -> ComponentEdit:
        declared = _get_declared_type(spellings, component["type"])
        name = component["name"]
        attributes = component.get("attributes", {})
        validate_component_name(name)
        validate_no_series(attributes, f"{declared.name} {name!r}")
        return ComponentEdit(
            kind=ComponentEditKind.CREATE,
            component_type=declared.name,
            name=name,
            attributes=attributes,
            refused_attributes=tuple(list_numbers_json_cannot_carry(attributes)),
        )

    @server.tool(annotations=_REPLACES)
    def write_series(
        ctx: Context, project: str, network: str, series: list[SeriesToWrite]
    ) -> SavedVersion:
        """Write time series onto components that exist, saved as one version.

        Each entry names the component's ``type``, the ``attribute``, the ``component``
        and one value for each timestep, in the network's timestep order. ``values``
        null removes the series; an empty list is refused, and so is a series named
        twice. A write that changes nothing writes no version.
        """
        with _raise_refusals_as_tool_errors():
            owner = Project.get(project)
            record = owner.get_network_record(network)
            spellings = ComponentTypeSpellings.build_for_framework(record.framework_name)
            summary = owner.write_series(
                network,
                _build_series_patch(spellings, series),
                title="write series",
                description=_build_version_note(ctx),
            )
        return {
            "project": owner.name,
            "name": network,
            "version_id": str(summary.version.version_id),
            "created": summary.created,
        }

    @server.tool(annotations=_CREATES)
    @takes_framework
    def import_network_file(
        project: str, name: str, path: str, framework: str, ctx: Context, description: str = ""
    ) -> ImportState:
        """Start importing a network file from the import folder, as version 1 of a new
        network.

        ``path`` is a name relative to the import folder, or an absolute path inside it;
        any other path is refused before a byte is read. The import runs in the
        background: pass the ``import_id`` to get_import to wait for it.
        """
        given = description if description.strip() else None
        with _raise_refusals_as_tool_errors():
            file = validate_path_in_folder(path, settings.import_folder)
            file_format = _get_import_format(file, framework)
            try:
                submitted = _build_network_imports().submit(
                    project,
                    name,
                    _read_file_chunks(file),
                    file_format=file_format,
                    file_name=file.name,
                    max_bytes=None,
                    description=given or _build_version_note(ctx) or None,
                    network_description=given,
                )
            except PermissionError as failure:
                raise UnreadableImportFileError(file) from failure
        return _build_import_state(submitted)

    @server.tool(annotations=_READ_ONLY)
    async def get_import(
        import_id: str,
        ctx: Context,
        wait_seconds: Annotated[float, Field(allow_inf_nan=False)] = 30.0,
    ) -> ImportState:
        """Read an import's state, waiting up to ``wait_seconds`` (at most 50) for it to
        end. Call again with the same id while ``status`` is queued or running."""
        imports = _build_network_imports()
        bound = min(max(wait_seconds, 0.0), MAX_IMPORT_WAIT_SECONDS)
        started = time.monotonic()
        while True:
            with _raise_refusals_as_tool_errors():
                current = await anyio.to_thread.run_sync(imports.get, import_id)
            elapsed = time.monotonic() - started
            if current.status in _ENDED_IMPORTS or elapsed >= bound:
                return _build_import_state(current)
            await ctx.report_progress(elapsed, bound, f"import {current.status.value}")
            await anyio.sleep(_IMPORT_POLL_SECONDS)

    return server


def _build_instructions(settings: McpSettings) -> str:
    return (
        "Read and build the projects and networks a modeller keeps in Conductor on this "
        "machine. Start with list_projects, then list_networks or get_network. "
        "To build a network: create_project, "
        "create_network, set_timesteps, add_components in batches, then write_series. "
        f"A file to import or a timestep CSV must be inside {settings.import_folder}; "
        "import a network file with import_network_file, then wait for it with get_import. "
        "If you change incompatible timesteps to import a model, tell the user what changed "
        "and what they can no longer model or solve. For investment periods, say what "
        "structure was lost and that Conductor does not yet solve PyPSA "
        "multi-investment-period models."
    )


_Tool = TypeVar("_Tool", bound=Callable[..., Any])


def _build_framework_choice(frameworks: type[StrEnum]) -> Callable[[_Tool], _Tool]:
    def set_framework_annotation(tool: _Tool) -> _Tool:
        # The module's string annotations resolve against its globals, where an enum
        # built for each server cannot be named.
        tool.__annotations__["framework"] = frameworks
        return tool

    return set_framework_annotation


def _build_version_note(ctx: Context) -> str:
    try:
        request = ctx.request_context.request
    except ValueError:
        # A tool called outside a request, which FastMCP allows, carries no note either.
        return ""
    # An in-memory client sends no HTTP request, so its versions carry no note.
    return build_request_note(request) if isinstance(request, Request) else ""


def _list_records(factory: ProjectFactory) -> list[ProjectRecord]:
    return sorted(factory.list_project_records(), key=lambda record: record.project.name)


def _build_project_summary(record: ProjectRecord) -> ProjectSummary:
    return {
        "name": record.project.name,
        "description": record.project.description,
        "created_at": record.created_at.isoformat(),
        "network_count": record.network_count,
    }


def _list_projects(project_text: str | None, network_text: str | None) -> list[ListedProject]:
    factory = Project.build_default_factory()
    listed: list[ListedProject] = []
    for record in _list_records(factory):
        name = record.project.name
        if not _is_match(name, project_text):
            continue
        networks = [
            _build_listed_network(network_record)
            for network_record in sorted(
                factory.get(name).list_network_records(),
                key=lambda network_record: network_record.key.name,
            )
            if _is_match(network_record.key.name, network_text)
        ]
        if network_text is not None and not networks:
            continue
        listed.append(
            {"name": name, "description": record.project.description, "networks": networks}
        )
    return listed


def _build_listed_network(record: NetworkRecord) -> ListedNetwork:
    return {
        "name": record.key.name,
        "framework": record.framework_name,
        "version_id": str(record.version.version_id),
        "created_at": record.created_at.isoformat(),
        "description": record.description,
        "timestep_count": len(record.timesteps),
        "component_counts": dict(record.component_counts),
    }


def _is_match(name: str, text: str | None) -> bool:
    return text is None or text.casefold() in name.casefold()


def _build_saved_version(
    project: str, name: str, version_id: VersionId, before: VersionId
) -> SavedVersion:
    return {
        "project": project,
        "name": name,
        "version_id": str(version_id),
        "created": version_id != before,
    }


def _get_declared_type(spellings: ComponentTypeSpellings, type_name: str) -> ComponentType:
    declared = spellings.find_declared_type(type_name)
    if declared is not None:
        return declared
    return spellings.get_component_type_by_url_token(type_name)


def _build_series_patch(
    spellings: ComponentTypeSpellings, series: list[SeriesToWrite]
) -> dict[str, dict[str, dict[str, list[ExtendedFloat] | None]]]:
    patch: dict[str, dict[str, dict[str, list[ExtendedFloat] | None]]] = {}
    for entry in series:
        declared = _get_declared_type(spellings, entry["type"])
        attribute, component, values = entry["attribute"], entry["component"], entry["values"]
        # Project.write_series reads an empty list as a removal, as it reads null.
        if values is not None and not values:
            raise EmptySeriesError(declared.name, attribute, component)
        by_component = patch.setdefault(declared.url_token, {}).setdefault(attribute, {})
        if component in by_component:
            raise DuplicateSeriesError(declared.name, attribute, component)
        by_component[component] = values
    return patch


def _build_network_imports() -> NetworkImports:
    return NetworkImports(
        Project.build_default_factory(),
        get_import_store(),
        get_import_staging_space(),
        get_import_executor(),
    )


def _get_import_format(file: Path, framework: str) -> str:
    """Matched on the framework as well as the extension, since two frameworks both read
    ``.nc`` files."""
    importable = [
        file_format
        for file_format in get_network_file_formats()
        if can_import_over_http(file_format)
        and file_format.framework.casefold() == framework.casefold()
    ]
    for file_format in importable:
        if file.suffix.lower() == file_format.file_extension.lower():
            return file_format.format
    raise UnknownImportFileTypeError(
        file, framework, sorted({file_format.file_extension for file_format in importable})
    )


def _read_file_chunks(file: Path) -> Iterator[bytes]:
    with file.open("rb") as stream:
        while chunk := stream.read(_FILE_CHUNK_BYTES):
            yield chunk


def _build_import_state(current: NetworkImport) -> ImportState:
    outcome = current.outcome
    return {
        "import_id": current.import_id,
        "status": current.status.value,
        "project": current.request.project,
        "name": current.request.name,
        "version_id": None
        if outcome is None or outcome.version_id is None
        else str(outcome.version_id),
        "failure_reason": None
        if outcome is None or outcome.failure_reason is None
        else str(outcome.failure_reason),
        "detail": None if outcome is None else outcome.detail,
    }


@contextmanager
def _raise_refusals_as_tool_errors() -> Iterator[None]:
    try:
        yield
    except _REFUSALS as failure:
        _raise_tool_error(failure)


def _raise_tool_error(failure: Exception) -> NoReturn:
    # str() of a KeyError quotes its message.
    if isinstance(failure, KeyError) and failure.args and isinstance(failure.args[0], str):
        message = failure.args[0]
    else:
        message = str(failure)
    raise ToolError(message) from failure
