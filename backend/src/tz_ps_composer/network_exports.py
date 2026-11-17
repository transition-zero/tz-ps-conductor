from __future__ import annotations

import logging
from collections.abc import Sequence
from dataclasses import dataclass
from typing import Protocol

from tz_ps_datawarehouse import (
    ExportStore,
    NetworkNotFoundError,
    NetworkWarehouse,
    ProjectNotFoundError,
    VersionNotFoundError,
)
from tz_ps_models import (
    ExportFailureReason,
    ExportOutcome,
    ExportRequest,
    FailureReason,
    NetworkExport,
    NetworkKey,
    VersionId,
)
from tz_ps_ports import (
    ExportExecutor,
    NetworkFileFormat,
    ObjectNotFoundError,
    SeekableBinaryStream,
    SolveError,
    build_log_context,
)
from tz_ps_runner import ExportFileRecord

from tz_ps_composer.errors import (
    ExportFileGoneError,
    ExportNotSucceededError,
    UnknownExportFormatError,
)
from tz_ps_composer.export_space import ExportSpace
from tz_ps_composer.network_file_formats import get_exportable_format
from tz_ps_composer.project import ProjectFactory

logger = logging.getLogger(__name__)

_REASON_BY_ERROR: tuple[tuple[type[Exception], ExportFailureReason], ...] = (
    (ProjectNotFoundError, ExportFailureReason.PROJECT_NOT_FOUND),
    (NetworkNotFoundError, ExportFailureReason.NETWORK_NOT_FOUND),
    (VersionNotFoundError, ExportFailureReason.VERSION_NOT_FOUND),
    (UnknownExportFormatError, ExportFailureReason.UNKNOWN_FILE_FORMAT),
)
_UNEXPECTED_DETAIL = "the export failed unexpectedly; the server log holds the cause"
_DISPATCH_DETAIL = "the export could not be queued to run"


class ExportFileWriter(Protocol):
    def write_file(self, record: ExportFileRecord) -> None:
        """Raises ``SolveError`` with the reason the write failed."""
        ...


@dataclass(frozen=True)
class NetworkExports:
    projects: ProjectFactory
    networks: NetworkWarehouse
    store: ExportStore
    space: ExportSpace
    formats: Sequence[NetworkFileFormat]
    exporter: ExportFileWriter
    executor: ExportExecutor

    def submit(
        self, project: str, name: str, *, file_format: str, version_id: VersionId | None = None
    ) -> NetworkExport:
        """Pins the version: with no ``version_id``, the version that is current now. Refuses
        a missing project, network or version, and a format that no writer of the network's
        framework has."""
        owner = self.projects.get(project)
        record = owner.get_network_record(name, version_id=version_id)
        exportable = get_exportable_format(self.formats, file_format, record.framework_name)
        request = ExportRequest(
            project=owner.name,
            name=name,
            version_id=record.version.version_id,
            framework=exportable.framework,
            format=exportable.format,
            file_name=f"{name}{exportable.file_extension}",
        )
        return self._submit_to_the_executor(self.store.submit(request))

    def get(self, export_id: str) -> NetworkExport:
        return self.store.get(export_id)

    def open_file(self, export_id: str) -> tuple[NetworkExport, SeekableBinaryStream]:
        """Raises ``ExportNotSucceededError`` for an export with no file yet or ever, and
        ``ExportFileGoneError`` for a file a download or the start-up sweep deleted."""
        exported = self.store.get(export_id)
        outcome = exported.outcome
        if outcome is None or outcome.file_key is None:
            raise ExportNotSucceededError(export_id, exported.status.value)
        try:
            return exported, self.space.open_file(outcome.file_key)
        except ObjectNotFoundError:
            raise ExportFileGoneError(export_id) from None

    def discard_file(self, export_id: str) -> None:
        self.space.discard_file(export_id)

    def mark_running(self, export_id: str) -> None:
        self.store.mark_running(export_id)

    def write_export_file(self, export_id: str) -> ExportOutcome:
        request = self.store.get(export_id).request
        try:
            self._write_file(export_id, request)
        except Exception as failure:
            return _build_failure(export_id, failure)
        return ExportOutcome.build_success(self.space.build_file_key(export_id))

    def _write_file(self, export_id: str, request: ExportRequest) -> None:
        get_exportable_format(self.formats, request.format, request.framework)
        handover = self.space.build_input_handover(export_id)
        key = NetworkKey(project=request.project, name=request.name)
        self.networks.write_handover(key, handover, request.version_id)
        record = ExportFileRecord(
            export_id=export_id,
            file_format=request.format,
            framework=request.framework,
            handover=handover.as_record(),
            file_key=self.space.build_file_key(export_id),
            log_context=build_log_context(),
        )
        self.exporter.write_file(record)

    def record_outcome(self, export_id: str, outcome: ExportOutcome) -> None:
        self.store.record_outcome(export_id, outcome)
        self.space.discard_input(export_id)

    def _submit_to_the_executor(self, submitted: NetworkExport) -> NetworkExport:
        try:
            self.executor.submit_export(submitted.export_id)
        except Exception:
            logger.exception("the executor did not accept export %r", submitted.export_id)
            failure = ExportOutcome.build_failure(
                ExportFailureReason.DISPATCH_ERROR, _DISPATCH_DETAIL
            )
            self.record_outcome(submitted.export_id, failure)
            return self.store.get(submitted.export_id)
        return submitted


def _build_failure(export_id: str, failure: Exception) -> ExportOutcome:
    reason = _find_reason(failure)
    if reason is None:
        logger.exception("export %r failed unexpectedly", export_id, exc_info=failure)
        return ExportOutcome.build_failure(ExportFailureReason.UNKNOWN, _UNEXPECTED_DETAIL)
    logger.info("export %r failed as %s: %s", export_id, reason.value, failure)
    return ExportOutcome.build_failure(reason, _build_detail(failure))


def _build_detail(failure: Exception) -> str:
    if isinstance(failure, SolveError):
        return failure.detail or ""
    # A KeyError's str() is the repr of its message.
    if isinstance(failure, KeyError) and failure.args:
        return str(failure.args[0])
    return str(failure)


def _find_reason(failure: Exception) -> ExportFailureReason | None:
    if isinstance(failure, SolveError):
        if failure.reason is FailureReason.OUT_OF_MEMORY:
            return ExportFailureReason.OUT_OF_MEMORY
        return ExportFailureReason.NETWORK_FILE_UNWRITABLE
    for error_type, reason in _REASON_BY_ERROR:
        if isinstance(failure, error_type):
            return reason
    return None
