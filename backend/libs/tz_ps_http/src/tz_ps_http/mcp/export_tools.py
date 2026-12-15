from __future__ import annotations

import hashlib
import json
import re
import shutil
import time
import uuid
from collections.abc import Sequence
from contextlib import closing
from pathlib import Path
from typing import Annotated, TypedDict

import anyio
from mcp.server import MCPServer
from mcp.server.mcpserver import Context
from mcp.types import ToolAnnotations
from pydantic import Field
from tz_ps_models import (
    ExportStatus,
    NetworkExport,
    NetworkStatus,
    UnknownAttributeError,
    VersionId,
)

from tz_ps_conductor import NetworkNotSolvedError, Project
from tz_ps_conductor.component_type_spellings import ComponentTypeSpellings
from tz_ps_conductor.dependencies import build_network_exports, get_export_executor
from tz_ps_conductor.network_exports import NetworkExports
from tz_ps_conductor.network_file_formats import get_results_format
from tz_ps_http.mcp.errors import NoSeriesToExportError
from tz_ps_http.mcp.tool_support import (
    CREATES,
    MAX_FOLLOW_UP_SECONDS,
    MAX_WAIT_SECONDS,
    POLL_SECONDS,
    REPLACES,
    as_version_id,
    get_declared_type,
    raise_refusals_as_tool_errors,
    read_until_ended,
)

_PART_SUFFIX = ".part"
_WRITING = "writing"
_FILE_CHUNK_BYTES = 1 << 20
_ENDED_EXPORTS = frozenset({ExportStatus.SUCCEEDED, ExportStatus.FAILED, ExportStatus.CANCELLED})
_UNSAFE_IN_A_FILE_NAME = re.compile(r"[^A-Za-z0-9._-]")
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
    failure_reason: str | None
    detail: str | None
    path: str | None
    size_bytes: int | None


class SeriesFile(TypedDict):
    project: str
    name: str
    version_id: str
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
        file from the import folder. export_results writes a whole solved network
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
            digest = _build_export_digest(
                owner.name, network, record.version.version_id, component_names
            )
            name = (
                f"{_build_safe_name(network)}-v{record.version.version_number}-"
                f"{declared.url_token}-{_build_safe_name(attribute)}-{digest}.csv"
            )
            file = export_folder / _build_safe_name(owner.name) / name
            file.parent.mkdir(exist_ok=True)
            # A name of its own, so two calls for one file never write the same part.
            part = file.with_name(f"{file.name}.{uuid.uuid4().hex}{_PART_SUFFIX}")
            written = owner.read_series_csv(
                network,
                url_token=declared.url_token,
                attribute=attribute,
                component_names=names,
                version_id=record.version.version_id,
            )
            try:
                with part.open("xb") as target, closing(written.iterate_csv()) as chunks:
                    for chunk in chunks:
                        target.write(chunk)
                part.replace(file)
            except BaseException:
                part.unlink(missing_ok=True)
                raise
            finally:
                written.discard()
        return {
            "project": owner.name,
            "name": network,
            "version_id": str(record.version.version_id),
            "type": declared.url_token,
            "attribute": attribute,
            "path": str(file),
            "size_bytes": file.stat().st_size,
            "timestep_count": len(record.timesteps),
            "component_count": len(dict.fromkeys(names)),
        }

    @server.tool(annotations=CREATES)
    def export_results(project: str, network: str, version_id: str) -> ExportState:
        """Start an export of one solved version as a file of its own framework, which
        holds the outputs and the objective, and may leave out a custom constraint's cells.

        The export runs in the background: pass the ``export_id`` to get_export, which
        waits for it and puts the file in the export folder. The server names the file,
        for the network, its version number and the export.
        A version with no results is refused, and so is a network whose framework has no
        file format that holds results. export_series writes one input series as a CSV.
        """
        with raise_refusals_as_tool_errors():
            owner = Project.get(project)
            record = owner.get_network_record(network, version_id=VersionId(version_id))
            if record.version.status is not NetworkStatus.SUCCEEDED:
                raise NetworkNotSolvedError(owner.name, network, record.version.status.value)
            exports = _build_network_exports()
            submitted = exports.submit(
                owner.name,
                network,
                file_format=get_results_format(exports.formats, record.framework_name).format,
                version_id=record.version.version_id,
            )
        return _build_export_state(submitted, None)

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
        later call answers the same file. ``writing`` says the server has not finished
        the file, which it goes on writing after this answers. The server keeps an
        export it has not written out only until it restarts: after that this is
        refused, and export_results starts a new one.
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
    """None while another call writes the file.

    The file's name ends in the export's id, so a file with that ending is this
    export's, whatever its project and network are named by now. Two names can become
    one safe name, so the project, the network and the version number never decide
    whose file it is."""
    request = exported.request
    ending = f"-{exported.export_id}{Path(request.file_name).suffix}"
    written = next(folder.rglob(f"*{ending}"), None)
    if written is not None:
        return written
    version = (
        Project.get(request.project)
        .get_network_record(request.name, version_id=request.version_id)
        .version
    )
    name = f"{_build_safe_name(request.name)}-v{version.version_number}{ending}"
    file = folder / _build_safe_name(request.project) / name
    file.parent.mkdir(exist_ok=True)
    part = file.with_name(file.name + _PART_SUFFIX)
    try:
        # Exclusive, so of two calls for one export only one copies.
        target = part.open("xb")
    except FileExistsError:
        return None
    try:
        with target:
            # Another call can write the file between the check above and this lock, and
            # it then deletes the object this one would copy.
            is_already_written = file.exists()
            if not is_already_written:
                _, stream = exports.open_file(exported.export_id)
                with stream:
                    shutil.copyfileobj(stream, target, _FILE_CHUNK_BYTES)
        if is_already_written:
            part.unlink(missing_ok=True)
            return file
        part.replace(file)
    except BaseException:
        part.unlink(missing_ok=True)
        raise
    exports.discard_file(exported.export_id)
    return file


def _build_export_digest(
    project: str, network: str, version_id: str, component_names: Sequence[str] | None
) -> str:
    """Two exports of different values never share a file: ``_build_safe_name`` gives
    ``a:b`` and ``a_b`` one name, a disk that ignores case gives ``Coast`` and ``coast``
    one file, and two versions saved on one parent hold one number."""
    names = None if component_names is None else list(component_names)
    identity = json.dumps([project, network, version_id, names]).encode("utf-8")
    return hashlib.sha256(identity).hexdigest()[:8]


def _build_safe_name(text: str) -> str:
    """One path segment that stays in its folder: no separator, and never only dots."""
    return _UNSAFE_IN_A_FILE_NAME.sub("_", text)[:_SAFE_NAME_LENGTH].strip(".") or "_"


def _build_export_state(exported: NetworkExport, file: Path | None) -> ExportState:
    outcome = exported.outcome
    is_unwritten = exported.status is ExportStatus.SUCCEEDED and file is None
    return {
        "export_id": exported.export_id,
        "status": _WRITING if is_unwritten else exported.status.value,
        "project": exported.request.project,
        "name": exported.request.name,
        "version_id": str(exported.request.version_id),
        "failure_reason": None
        if outcome is None or outcome.failure_reason is None
        else outcome.failure_reason.value,
        "detail": None if outcome is None else outcome.detail,
        "path": None if file is None else str(file),
        "size_bytes": None if file is None else file.stat().st_size,
    }
