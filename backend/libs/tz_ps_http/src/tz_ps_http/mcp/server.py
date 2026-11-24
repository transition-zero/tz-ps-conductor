"""The tools call ``Project`` in this process, so the server has to run inside the
process that holds the storage root."""

from __future__ import annotations

import json
import time
from collections.abc import Iterator, Mapping
from contextlib import contextmanager
from dataclasses import dataclass
from enum import StrEnum
from pathlib import Path
from typing import Any, NoReturn, TypedDict

import anyio
from mcp.server import MCPServer
from mcp.server.mcpserver import Context
from mcp.server.mcpserver.exceptions import ToolError
from mcp.types import ToolAnnotations
from tz_ps_models import (
    ComponentType,
    ExtendedFloat,
    ImportStatus,
    NetworkImport,
    NetworkRecord,
    ProjectRecord,
    VersionId,
)
from tz_ps_ports import NetworkLoadError

from tz_ps_conductor import (
    Network,
    NetworkNotFoundError,
    Project,
    ProjectFactory,
    ProjectNotFoundError,
    VersionNotFoundError,
)
from tz_ps_conductor.component_type_spellings import ComponentTypeSpellings
from tz_ps_conductor.dependencies import (
    get_import_executor,
    get_import_staging_space,
    get_import_store,
    get_network_file_formats,
)
from tz_ps_conductor.network_file_formats import can_import_over_http
from tz_ps_conductor.network_imports import NetworkImports
from tz_ps_conductor.numeric_attributes import list_boolean_failures, validate_numeric_attributes
from tz_ps_http.mcp.errors import McpError, UnknownImportFileTypeError
from tz_ps_http.mcp.paths import validate_path_in_folder
from tz_ps_http.mcp.time_axis import TimeCsv, TimeSpan, read_timesteps

SERVER_NAME = "TZ Power System Conductor"
MAX_IMPORT_WAIT_SECONDS = 50.0
"""Under the 60 seconds after which the MCP clients tested so far give up on a call."""
_IMPORT_POLL_SECONDS = 0.5
_FILE_CHUNK_BYTES = 1 << 20
_FOLLOW_UP = (
    "The network has no components. Set its timesteps, then add components, a bus "
    "before any load, generator or line that names it. The notebooks under "
    "docs/examples/pypsa each build one PyPSA network this way; follow the one "
    "closest to the network you want."
)
_FOLLOW_UP_READY = (
    "The network has no components. Add components, a bus "
    "before any load, generator or line that names it. The notebooks under "
    "docs/examples/pypsa each build one PyPSA network this way; follow the one "
    "closest to the network you want."
)
_REFUSALS = (McpError, ValueError, KeyError, FileNotFoundError, NetworkLoadError)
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
    max_import_bytes: int


class FrameworkName(StrEnum):
    """The only framework the tools create a network on, as the frontend does."""

    PYPSA = "PyPSA"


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


class NetworkExample(TypedDict):
    path: str
    title: str


class CreatedNetwork(TypedDict):
    project: str
    name: str
    framework: str
    version_id: str
    follow_up: str
    examples: list[NetworkExample]
    timestep_count: int


class CopiedNetwork(TypedDict):
    project: str
    name: str
    version_id: str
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
    def create_network(
        project: str,
        name: str,
        framework: FrameworkName,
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
        A refusal writes nothing. ``examples`` names notebooks that build a PyPSA
        network; an installed image that does not carry them leaves the list empty.
        """
        with _raise_refusals_as_tool_errors():
            labels = read_timesteps(timesteps, span, csv, allowed_folder=settings.import_folder)
            owner = Project.get(project)
            created = Network(name=name, framework=framework)
            if labels is not None:
                created.timesteps = labels
            created.description = description
            saved = owner.save_network(created, title="create network")
        return {
            "project": owner.name,
            "name": name,
            "framework": framework,
            "version_id": str(saved.version_id),
            "follow_up": _FOLLOW_UP if labels is None else _FOLLOW_UP_READY,
            "examples": _list_network_examples(),
            "timestep_count": 0 if labels is None else len(labels),
        }

    @server.tool(annotations=_CREATES)
    def copy_network(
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
                version_id=held,
                title=title,
                description=description,
            )
        return {
            "project": destination,
            "name": to_name,
            "version_id": str(saved.version_id),
            "source_project": project,
            "source_name": name,
            "source_version_id": str(source.version.version_id),
        }

    @server.tool(annotations=_REPLACES)
    def set_timesteps(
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
            saved = owner.update_timesteps(network, labels, title="set timesteps")
        return _build_saved_version(owner.name, network, saved.version_id, before)

    @server.tool(annotations=_CREATES)
    def add_components(
        project: str, network: str, components: list[ComponentToAdd]
    ) -> SavedVersion:
        """Add a batch of components to a network, saved as one version.

        Each component names its ``type`` (``Bus``, ``Generator``, or the plural URL
        form such as ``generators``), a ``name`` free in that type, and the static
        ``attributes`` to set. A series goes through write_series once the component
        exists. A refusal of any component writes none of them.
        """
        with _raise_refusals_as_tool_errors():
            owner = Project.get(project)
            held = owner.get_network_without_series_values(network)
            spellings = ComponentTypeSpellings.build_for_framework(held.framework_name)
            for component in components:
                declared = _get_declared_type(spellings, component["type"])
                attributes = component.get("attributes", {})
                refused = list_boolean_failures(held.model, declared.name, attributes)
                with validate_numeric_attributes(declared.name, component["name"], refused):
                    held.add_component(declared.name, component["name"], **attributes)
            before = owner.get_network_record(network).version.version_id
            saved = held.save(title=f"add {len(components)} component(s)")
        return _build_saved_version(owner.name, network, saved.version_id, before)

    @server.tool(annotations=_REPLACES)
    def write_series(project: str, network: str, series: list[SeriesToWrite]) -> SavedVersion:
        """Write time series onto components that exist, saved as one version.

        Each entry names the component's ``type``, the ``attribute``, the ``component``
        and one value for each timestep, in the network's timestep order. ``values``
        null removes the series. A write that changes nothing writes no version.
        """
        with _raise_refusals_as_tool_errors():
            owner = Project.get(project)
            record = owner.get_network_record(network)
            spellings = ComponentTypeSpellings.build_for_framework(record.framework_name)
            summary = owner.write_series(
                network, _build_series_patch(spellings, series), title="write series"
            )
        return {
            "project": owner.name,
            "name": network,
            "version_id": str(summary.version.version_id),
            "created": summary.created,
        }

    @server.tool(annotations=_CREATES)
    def import_network_file(
        project: str, name: str, path: str, framework: FrameworkName, description: str = ""
    ) -> ImportState:
        """Start importing a network file from the import folder, as version 1 of a new
        network.

        ``path`` must be inside the import folder; any other path is refused before a
        byte is read. The import runs in the background: pass the ``import_id`` to
        get_import to wait for it.
        """
        with _raise_refusals_as_tool_errors():
            file = validate_path_in_folder(path, settings.import_folder)
            file_format = _get_import_format(file, framework)
            submitted = _build_network_imports().submit(
                project,
                name,
                _read_file_chunks(file),
                file_format=file_format,
                file_name=file.name,
                max_bytes=settings.max_import_bytes,
                description=description or None,
            )
        return _build_import_state(submitted)

    @server.tool(annotations=_READ_ONLY)
    async def get_import(import_id: str, ctx: Context, wait_seconds: float = 30.0) -> ImportState:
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
        "import a network file with import_network_file, then wait for it with get_import."
    )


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
        url_token = _get_declared_type(spellings, entry["type"]).url_token
        by_component = patch.setdefault(url_token, {}).setdefault(entry["attribute"], {})
        by_component[entry["component"]] = entry["values"]
    return patch


def _build_network_imports() -> NetworkImports:
    return NetworkImports(
        Project.build_default_factory(),
        get_import_store(),
        get_import_staging_space(),
        get_import_executor(),
    )


def _get_import_format(file: Path, framework: FrameworkName) -> str:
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


def _find_examples_root() -> Path | None:
    """The checkout's notebooks. An installed image does not carry them."""
    for parent in Path(__file__).resolve().parents:
        candidate = parent / "docs" / "examples" / "pypsa"
        if candidate.is_dir():
            return candidate
    return None


def _list_network_examples() -> list[NetworkExample]:
    root = _find_examples_root()
    if root is None:
        return []
    # A notebook the process cannot read is left out. The network is already saved.
    try:
        paths = sorted(root.glob("*/*.ipynb"))
    except OSError:
        return []
    examples: list[NetworkExample] = []
    for path in paths:
        title = _read_notebook_title(path)
        if title is None:
            continue
        examples.append(
            {
                "path": f"docs/examples/pypsa/{path.relative_to(root).as_posix()}",
                "title": title,
            }
        )
    return examples


def _read_notebook_title(path: Path) -> str | None:
    try:
        document = json.loads(path.read_text(encoding="utf-8"))
        cells = document["cells"]
    except (OSError, UnicodeError, json.JSONDecodeError, TypeError, KeyError, AttributeError):
        return None
    if not isinstance(cells, list):
        return None
    for cell in cells:
        if not isinstance(cell, Mapping) or cell.get("cell_type") != "markdown":
            continue
        source = cell.get("source", "")
        text = "".join(source) if isinstance(source, list) else source
        if not isinstance(text, str):
            continue
        for line in text.splitlines():
            stripped = line.strip()
            if stripped.startswith("#"):
                return stripped.lstrip("#").strip()
    return None


@contextmanager
def _raise_refusals_as_tool_errors() -> Iterator[None]:
    try:
        yield
    except _REFUSALS as failure:
        _raise_tool_error(failure)


def _raise_tool_error(failure: Exception) -> NoReturn:
    if isinstance(failure, KeyError) and failure.args and isinstance(failure.args[0], str):
        message = failure.args[0]
    else:
        message = str(failure)
    raise ToolError(message) from failure
