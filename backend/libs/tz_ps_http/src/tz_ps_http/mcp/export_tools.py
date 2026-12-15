from __future__ import annotations

import csv
import hashlib
import io
import json
import re
import shutil
import time
import uuid
from collections.abc import Iterable, Iterator, Sequence
from contextlib import closing
from pathlib import Path
from typing import Annotated, TypedDict

import anyio
from mcp.server import MCPServer
from mcp.server.mcpserver import Context
from mcp.types import ToolAnnotations
from pydantic import Field
from tz_ps_models import (
    ComponentSelection,
    ExportStatus,
    NetworkExport,
    NetworkRecord,
    NetworkStatus,
    UnknownAttributeError,
    VersionId,
    VersionInfo,
)

from tz_ps_conductor import Project
from tz_ps_conductor.component_type_spellings import ComponentTypeSpellings
from tz_ps_conductor.dependencies import build_network_exports, get_export_executor
from tz_ps_conductor.errors import ExportFileGoneError
from tz_ps_conductor.network_exports import NetworkExports
from tz_ps_conductor.network_file_formats import get_results_format
from tz_ps_http.mcp.component_table import build_component_table
from tz_ps_http.mcp.errors import NoComponentsToExportError, NoSeriesToExportError
from tz_ps_http.mcp.tool_support import (
    CANCELS,
    CREATES,
    MAX_FOLLOW_UP_SECONDS,
    MAX_WAIT_SECONDS,
    POLL_SECONDS,
    REPLACES,
    NamedSource,
    as_version_id,
    build_named_source,
    build_version_name,
    get_declared_type,
    list_versions_if_held,
    raise_refusals_as_tool_errors,
    read_until_ended,
)
from tz_ps_http.results import read_page_outputs

_PART_SUFFIX = ".part"
_WRITING = "writing"
_FILE_CHUNK_BYTES = 1 << 20
_ENDED_EXPORTS = frozenset({ExportStatus.SUCCEEDED, ExportStatus.FAILED, ExportStatus.CANCELLED})
_UNSAFE_IN_A_FILE_NAME = re.compile(r"[^A-Za-z0-9._-]")
_NAME_TOKEN_LENGTH = 8
_SAFE_NAME_LENGTH = 64
"""A file name holds two safe names, and a disk caps a name at 255 characters. A cut
name can match another, which the digest or the export id at the end of each file name
keeps apart."""
_WRITES_A_FILE = ToolAnnotations(
    read_only_hint=False, destructive_hint=False, idempotent_hint=True, open_world_hint=False
)


class ExportState(TypedDict):
    export_id: str
    status: str
    project: str
    name: str
    version_id: str
    version_number: int | None
    version_title: str | None
    version_number_is_shared: bool | None
    failure_reason: str | None
    detail: str | None
    path: str | None
    size_bytes: int | None


class ComponentsFile(NamedSource):
    type: str
    path: str
    size_bytes: int
    component_count: int
    columns: list[str]


class SeriesFile(NamedSource):
    type: str
    attribute: str
    path: str
    size_bytes: int
    timestep_count: int
    component_count: int


def add_export_tools(server: MCPServer, export_folder: Path) -> None:
    @server.tool(annotations=REPLACES)
    def export_series(
        project: str,
        network: str,
        component_type: str,
        attribute: str,
        component_names: Annotated[list[str], Field(min_length=1)] | None = None,
        version_id: str | None = None,
    ) -> SeriesFile:
        """Write one input ``attribute``'s series of one ``component_type`` as a CSV file
        in the export folder, and answer its ``path``, so no value passes through the
        call: a ``timestep`` column, then a column for each component, headed by its
        name and the attribute's unit.

        ``component_names`` omitted writes every component that holds a series for the
        attribute; a component named that holds none has an empty column.
        ``version_id`` omitted reads the current version. The server names the file for
        the network, its version number, the type and the attribute, then an id, in a
        folder for its project. A later call replaces the file only when it reads the
        same version and asks for the same components.
        Name the file to the user by the network, version, type and attribute; give the
        ``path`` only when the user asks where the file is. write_series reads such a
        file from the import folder. export_network writes a whole network
        instead.
        """
        with raise_refusals_as_tool_errors():
            owner = Project.get(project)
            record = owner.get_network_record(network, version_id=as_version_id(version_id))
            spellings = ComponentTypeSpellings.build_for_framework(record.framework_name)
            declared = get_declared_type(spellings, component_type)
            if declared.find_parameter_type(attribute) is None:
                raise UnknownAttributeError(f"{declared.name} declares no attribute {attribute!r}")
            names = component_names or sorted(
                {
                    held.identity.component_name
                    for held in owner.get_series_index(
                        network,
                        version_id=record.version.version_id,
                        url_tokens=(declared.url_token,),
                        attributes=(attribute,),
                    ).series
                }
            )
            if not names:
                raise NoSeriesToExportError(network, declared.name, attribute)
            digest = _build_export_digest(owner.name, network, record.version, component_names)
            name = (
                f"{_build_safe_name(network)}-v{record.version.version_number}-"
                f"{declared.url_token}-{_build_safe_name(attribute)}-{digest}.csv"
            )
            file = export_folder / _build_safe_name(owner.name) / name
            file.parent.mkdir(exist_ok=True)
            written = owner.read_series_csv(
                network,
                url_token=declared.url_token,
                attribute=attribute,
                component_names=names,
                version_id=record.version.version_id,
            )
            try:
                with closing(written.iterate_csv()) as chunks:
                    _write_file(file, chunks)
            finally:
                written.discard()
            source = build_named_source(owner, network, record.version)
        return {
            **source,
            "type": declared.url_token,
            "attribute": attribute,
            "path": str(file),
            "size_bytes": file.stat().st_size,
            "timestep_count": len(record.timesteps),
            "component_count": len(dict.fromkeys(names)),
        }

    @server.tool(annotations=REPLACES)
    def export_components(
        project: str,
        network: str,
        component_type: str,
        version_id: str | None = None,
    ) -> ComponentsFile:
        """Write the table of one ``component_type`` as a CSV file in the export folder,
        as the Components tab of Conductor's UI exports every column, and answer its
        ``path``, so no value passes through the call: a ``name`` column, then a column
        for each input attribute, then, for a solved version, one for each output.

        A cell holds the component's own value, and is empty where the component holds
        none: a default is not written. A series is written as ``series ·`` and its
        number of timesteps, and a curve as ``curve ·`` and its number of points;
        export_series writes the values of an input series. ``columns`` lists the
        header. ``version_id`` omitted reads the current version. The server names the
        file for the network, its version number and the type, then an id, in a folder
        for its project, and a later call for the same three replaces the file.
        """
        with raise_refusals_as_tool_errors():
            owner = Project.get(project)
            record = owner.get_network_record(network, version_id=as_version_id(version_id))
            version = record.version.version_id
            spellings = ComponentTypeSpellings.build_for_framework(record.framework_name)
            declared = get_declared_type(spellings, component_type)
            page = owner.get_network_no_series(
                network, version_id=version, components=ComponentSelection(declared.name)
            )
            if not page.bodies:
                raise NoComponentsToExportError(network, declared.name)
            index = owner.get_series_index(
                network, version_id=version, url_tokens=(declared.url_token,)
            )
            outputs = read_page_outputs(owner, network, page, declared)
            header, *rows = build_component_table(
                declared,
                page.bodies,
                {
                    (held.identity.component_name, held.identity.attribute): held.length
                    for held in index.series
                },
                outputs if outputs.status is NetworkStatus.SUCCEEDED else None,
            )
            name = (
                f"{_build_safe_name(network)}-v{record.version.version_number}-"
                f"{declared.url_token}-"
                f"{_build_export_digest(owner.name, network, record.version, None)}.csv"
            )
            file = export_folder / _build_safe_name(owner.name) / name
            _write_file(file, _iterate_csv_lines([header, *rows]))
            source = build_named_source(owner, network, record.version)
        return {
            **source,
            "type": declared.url_token,
            "path": str(file),
            "size_bytes": file.stat().st_size,
            "component_count": len(rows),
            "columns": header,
        }

    @server.tool(annotations=CREATES)
    def export_network(
        project: str,
        network: str,
        version_id: str,
        file_name: Annotated[str, Field(min_length=1)] | None = None,
    ) -> ExportState:
        """Start an export of one version as a file of its own framework. A solved
        version's file holds the outputs and the objective, and may leave out a custom
        constraint's cells; a version with no results gives a file of its inputs.

        The export runs in the background: pass the ``export_id`` to get_export, which
        waits for it and puts the file in the export folder, in a folder for its project.
        cancel_export stops it. ``file_name`` omitted, the server names the file for the
        network and its version number, and no other export takes that name.
        ``file_name`` given names the file: the server keeps its letters, digits, ``.``,
        ``_`` and ``-``, writes ``_`` for each other character, and adds the format's file
        extension. get_export then replaces a file of that name in the project's folder,
        so give the name of an earlier export to replace it, and a new name to keep both.
        A network whose framework has no file format that holds results is refused.
        export_series writes one input series as a CSV.
        """
        with raise_refusals_as_tool_errors():
            owner = Project.get(project)
            record = owner.get_network_record(network, version_id=VersionId(version_id))
            exports = _build_network_exports()
            written_as = get_results_format(exports.formats, record.framework_name)
            submitted = exports.submit(
                owner.name,
                network,
                file_format=written_as.format,
                version_id=record.version.version_id,
                file_name=_build_export_file_name(record, written_as.file_extension, file_name),
            )
        return _build_export_state(submitted, None)

    @server.tool(annotations=CANCELS)
    def cancel_export(export_id: str) -> ExportState:
        """Stop an export that has not ended, and discard what it wrote so far. An export
        that succeeded or failed is refused, and a file get_export wrote stays; one
        already cancelled is answered as it is."""
        with raise_refusals_as_tool_errors():
            return _build_export_state(_build_network_exports().cancel(export_id), None)

    @server.tool(annotations=_WRITES_A_FILE)
    async def get_export(
        export_id: str,
        ctx: Context,
        wait_seconds: Annotated[float, Field(allow_inf_nan=False)] = 30.0,
    ) -> ExportState:
        """Read an export's state, waiting up to ``wait_seconds`` (at most 50) for it to
        end. Call again with the same id while ``status`` is queued, running or writing.

        Once the export has ended well, this writes the file into the export folder, in
        a folder for its project, and answers ``succeeded`` with its ``path`` and size; a
        later call answers the file at that path. ``writing`` says the server has not
        finished the file, which it goes on writing after this answers. The file
        replaces any file at its path. The server keeps an export it has not written out
        only until it restarts: after that this is refused, and export_network starts a
        new one.
        """
        exports = _build_network_exports()
        started = time.monotonic()
        current = await read_until_ended(
            lambda: exports.get(export_id),
            lambda read: read.status in _ENDED_EXPORTS,
            ctx,
            wait_seconds,
            "export running",
        )
        if current.status is not ExportStatus.SUCCEEDED:
            return _build_export_state(current, None)
        unused = min(max(wait_seconds, 0.0), MAX_WAIT_SECONDS) - (time.monotonic() - started)
        file = None
        with (
            anyio.move_on_after(max(unused, 0.0) + MAX_FOLLOW_UP_SECONDS),
            raise_refusals_as_tool_errors(),
        ):
            while file is None:
                # Left to finish when the time is up: the next call finds the file.
                file = await anyio.to_thread.run_sync(
                    _write_export_file, exports, current, export_folder, abandon_on_cancel=True
                )
                if file is None:
                    await anyio.sleep(POLL_SECONDS)
        return _build_export_state(current, file)


def discard_unfinished_export_files(export_folder: Path) -> None:
    """Call it at start-up: a copy the last process did not finish left its part file,
    which would hold every later call for that export at ``writing``."""
    for part in export_folder.rglob(f"*{_PART_SUFFIX}"):
        part.unlink(missing_ok=True)


def _build_network_exports() -> NetworkExports:
    return build_network_exports(get_export_executor())


def _write_export_file(
    exports: NetworkExports, exported: NetworkExport, folder: Path
) -> Path | None:
    """None while another call writes a file to the export's path. The file replaces any
    file at that path."""
    request = exported.request
    file = folder / _build_safe_name(request.project) / _build_safe_name(request.file_name)
    if not exports.has_file(exported):
        return _get_written_file(file, exported)
    file.parent.mkdir(exist_ok=True)
    part = file.with_name(file.name + _PART_SUFFIX)
    try:
        # Exclusive, and held until the object is deleted, so of two calls for one path
        # only one copies, and the other never reads an object that is being deleted.
        part.open("xb").close()
    except FileExistsError:
        return None
    copy = part.with_name(f"{file.name}.copy{_PART_SUFFIX}")
    try:
        if not exports.has_file(exported):
            return _get_written_file(file, exported)
        _, stream = exports.open_file(exported.export_id)
        with stream, copy.open("wb") as target:
            shutil.copyfileobj(stream, target, _FILE_CHUNK_BYTES)
        copy.replace(file)
        exports.discard_file(exported.export_id)
    finally:
        copy.unlink(missing_ok=True)
        part.unlink(missing_ok=True)
    return file


def _get_written_file(file: Path, exported: NetworkExport) -> Path:
    """The file this export wrote, once its object is gone. Two exports can name one file,
    so a file older than this export's end is another export's: this one's object is
    deleted only after its file is whole, and the file is written after the export ends."""
    finished = exported.finished_at
    try:
        modified = file.stat().st_mtime
    except FileNotFoundError:
        modified = None
    if finished is None or modified is None or modified <= finished.timestamp():
        raise ExportFileGoneError(exported.export_id)
    return file


def _write_file(file: Path, chunks: Iterable[bytes]) -> None:
    file.parent.mkdir(exist_ok=True)
    # A name of its own, so two calls for one file never write the same part.
    part = file.with_name(f"{file.name}.{uuid.uuid4().hex}{_PART_SUFFIX}")
    try:
        with part.open("xb") as target:
            for chunk in chunks:
                target.write(chunk)
        part.replace(file)
    except BaseException:
        part.unlink(missing_ok=True)
        raise


def _iterate_csv_lines(rows: Iterable[list[str]]) -> Iterator[bytes]:
    line = io.StringIO(newline="")
    writer = csv.writer(line)
    for row in rows:
        writer.writerow(row)
        yield line.getvalue().encode("utf-8")
        line.seek(0)
        line.truncate()


def _build_export_file_name(record: NetworkRecord, extension: str, given: str | None) -> str:
    if given is None:
        # A token of its own, because two versions of one network can hold one number.
        stem = (
            f"{_build_safe_name(record.key.name)}-v{record.version.version_number}-"
            f"{uuid.uuid4().hex[:_NAME_TOKEN_LENGTH]}"
        )
    else:
        stem = _build_safe_name(given.removesuffix(extension))
    return f"{stem}{extension}"


def _build_export_digest(
    project: str, network: str, version: VersionInfo, component_names: Sequence[str] | None
) -> str:
    """Two exports of different values never share a file: ``_build_safe_name`` gives
    ``a:b`` and ``a_b`` one name, a disk that ignores case gives ``Coast`` and ``coast``
    one file, two versions saved on one parent hold one number, and a PostgreSQL warehouse
    gives a network created again under its name the version ids of the one before it."""
    names = None if component_names is None else list(component_names)
    identity = json.dumps(
        [project, network, version.version_id, version.created_at.isoformat(), names]
    ).encode("utf-8")
    return hashlib.sha256(identity).hexdigest()[:8]


def _build_safe_name(text: str) -> str:
    """One path segment that stays in its folder: no separator, and never only dots."""
    return _UNSAFE_IN_A_FILE_NAME.sub("_", text)[:_SAFE_NAME_LENGTH].strip(".") or "_"


def _build_export_state(exported: NetworkExport, file: Path | None) -> ExportState:
    outcome = exported.outcome
    is_unwritten = exported.status is ExportStatus.SUCCEEDED and file is None
    request = exported.request
    version = build_version_name(
        list_versions_if_held(request.project, request.name),
        request.version_id,
        lambda info: info.created_at <= exported.created_at,
    )
    return {
        "export_id": exported.export_id,
        "status": _WRITING if is_unwritten else exported.status.value,
        "project": request.project,
        "name": request.name,
        "version_id": str(request.version_id),
        "version_number": version.number,
        "version_title": version.title,
        "version_number_is_shared": version.number_is_shared,
        "failure_reason": None
        if outcome is None or outcome.failure_reason is None
        else outcome.failure_reason.value,
        "detail": None if outcome is None else outcome.detail,
        "path": None if file is None else str(file),
        "size_bytes": None if file is None else file.stat().st_size,
    }
