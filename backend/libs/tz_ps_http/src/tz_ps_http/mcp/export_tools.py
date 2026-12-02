from __future__ import annotations

import re
import shutil
from pathlib import Path
from typing import Annotated, TypedDict

import anyio
from mcp.server import MCPServer
from mcp.server.mcpserver import Context
from mcp.types import ToolAnnotations
from pydantic import Field
from tz_ps_models import ExportStatus, NetworkExport, NetworkStatus, VersionId

from tz_ps_conductor import NetworkNotSolvedError, Project
from tz_ps_conductor.dependencies import build_network_exports, get_export_executor
from tz_ps_conductor.network_exports import NetworkExports
from tz_ps_http.mcp.errors import ExportBeingWrittenError
from tz_ps_http.mcp.tool_support import (
    CREATES,
    raise_refusals_as_tool_errors,
    read_until_ended,
)

EXPORT_FORMAT = "pypsa-netcdf"
"""The one format whose file holds a solve's outputs and objective."""
_PART_SUFFIX = ".part"
_FILE_CHUNK_BYTES = 1 << 20
_ENDED_EXPORTS = frozenset({ExportStatus.SUCCEEDED, ExportStatus.FAILED, ExportStatus.CANCELLED})
_UNSAFE_IN_A_FILE_NAME = re.compile(r"[^A-Za-z0-9._-]")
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


def add_export_tools(server: MCPServer, export_folder: Path) -> None:
    @server.tool(annotations=CREATES)
    def export_results(project: str, network: str, version_id: str) -> ExportState:
        """Start an export of one solved version as a PyPSA NetCDF file, which holds the
        outputs and the objective but not the cells of a custom constraint.

        The export runs in the background: pass the ``export_id`` to get_export, which
        waits for it and puts the file in the export folder. The server names the file.
        A version with no results, and a network of another framework, are refused.
        """
        with raise_refusals_as_tool_errors():
            owner = Project.get(project)
            record = owner.get_network_record(network, version_id=VersionId(version_id))
            if record.version.status is not NetworkStatus.SUCCEEDED:
                raise NetworkNotSolvedError(owner.name, network, record.version.status.value)
            submitted = _build_network_exports().submit(
                owner.name,
                network,
                file_format=EXPORT_FORMAT,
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
        end. Call again with the same id while ``status`` is queued or running.

        Once it has succeeded, this writes the file into the export folder and answers
        its ``path`` and size; a later call answers the same file. The server keeps an
        export it has not written out only until it restarts: after that this is
        refused, and export_results starts a new one.
        """
        exports = _build_network_exports()
        current = await read_until_ended(
            lambda: exports.get(export_id),
            lambda read: read.status in _ENDED_EXPORTS,
            ctx,
            wait_seconds,
            "export running",
        )
        if current.status is not ExportStatus.SUCCEEDED:
            return _build_export_state(current, None)
        with raise_refusals_as_tool_errors():
            file = await anyio.to_thread.run_sync(
                _write_export_file, exports, current, export_folder
            )
        return _build_export_state(current, file)


def discard_unfinished_export_files(export_folder: Path) -> None:
    """Call it at start-up: a copy the last process did not finish left its part file,
    which would refuse every later copy of that export."""
    for part in export_folder.glob(f"*{_PART_SUFFIX}"):
        part.unlink(missing_ok=True)


def _build_network_exports() -> NetworkExports:
    return build_network_exports(get_export_executor())


def _write_export_file(exports: NetworkExports, exported: NetworkExport, folder: Path) -> Path:
    """The file's name ends in the export's id, so a file of that name is this export's,
    and nothing a caller sends is part of a path."""
    request = exported.request
    name = _UNSAFE_IN_A_FILE_NAME.sub("_", request.name)
    file = folder / f"{name}-{exported.export_id}{Path(request.file_name).suffix}"
    if file.exists():
        return file
    part = file.with_name(file.name + _PART_SUFFIX)
    try:
        # Exclusive, so of two calls for one export only one copies.
        target = part.open("xb")
    except FileExistsError:
        raise ExportBeingWrittenError(exported.export_id, file) from None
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


def _build_export_state(exported: NetworkExport, file: Path | None) -> ExportState:
    outcome = exported.outcome
    return {
        "export_id": exported.export_id,
        "status": exported.status.value,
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
