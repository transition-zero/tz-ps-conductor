"""The export process's preparation of one export's write: ``build_prepared_export`` is the
``PreparedExportFactory`` the composition root gives ``tz_ps_runner.LocalProcessExporter``.
"""

from __future__ import annotations

import shutil
from dataclasses import dataclass
from pathlib import Path

from tz_ps_datawarehouse import DuckdbLimits, StorageConfig
from tz_ps_datawarehouse.solved_network import read_network_handover
from tz_ps_ports import NetworkFileWriter, NetworkHandover, StoredObject
from tz_ps_runner import ExportFileRecord, PreparedExport, SolveProcessLog

from tz_ps_conductor.dependencies import (
    build_logging_config,
    build_memory_limits,
    build_object_store,
    discover_frameworks,
)
from tz_ps_conductor.logging_config import configure_forwarded_logging
from tz_ps_conductor.network_file_formats import (
    discover_network_file_formats,
    get_exportable_format,
)
from tz_ps_conductor.solve_process import load_solve_runtime

_FILE_STEM = "export"
_QUERY_SPILL_DIRECTORY = "duckdb"


def build_prepared_export(
    storage: StorageConfig, record: ExportFileRecord, directory: Path, log: SolveProcessLog
) -> PreparedExport:
    """The composition root binds ``storage``, the API's own, so the write reads the input
    through the store the API wrote it with."""
    configure_forwarded_logging(build_logging_config(), log.write_log_record)
    # Discovered here, so the lazy discovery never configures logging again.
    discover_frameworks()
    writer = get_exportable_format(
        discover_network_file_formats(), record.file_format, record.framework
    )
    load_solve_runtime(record.framework)
    object_store = build_object_store(storage)
    write = _ExportFileWrite(
        writer=writer,
        handover=NetworkHandover.build_from_record(record.handover, object_store),
        target=StoredObject(object_store, record.file_key),
        path=directory / f"{_FILE_STEM}{writer.file_extension}",
        limits=DuckdbLimits(
            build_memory_limits().memory_limit_bytes,
            directory / _QUERY_SPILL_DIRECTORY,
            storage.duckdb_threads,
        ),
    )
    return PreparedExport(write.run, record)


@dataclass(frozen=True)
class _ExportFileWrite:
    writer: NetworkFileWriter
    handover: NetworkHandover
    target: StoredObject
    path: Path
    limits: DuckdbLimits

    def run(self) -> None:
        self.writer.write(read_network_handover(self.handover, self.limits), self.path)
        with self.path.open("rb") as source, self.target.open_for_write() as stream:
            shutil.copyfileobj(source, stream)
