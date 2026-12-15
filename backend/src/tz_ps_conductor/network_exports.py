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
    ExportStatus,
    FailureReason,
    LocatedMessage,
    NetworkExport,
    NetworkKey,
    RecordResult,
    VersionId,
)
from tz_ps_ports import (
    ExportExecutor,
    NetworkFileFormat,
    ObjectNotFoundError,
    SeekableBinaryStream,
    SolveCancellation,
    SolveCancelledError,
    SolveError,
    UnwritableNetworkError,
    build_log_context,
)
from tz_ps_runner import ExportFileRecord

from tz_ps_conductor.errors import (
    ExportFileGoneError,
    ExportFinishedError,
    ExportNotSucceededError,
    UnknownExportFormatError,
)
from tz_ps_conductor.export_space import ExportSpace
from tz_ps_conductor.network_file_formats import get_exportable_format
from tz_ps_conductor.project import ProjectFactory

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
    def write_file(self, record: ExportFileRecord, cancellation: SolveCancellation) -> None:
        """Raises ``UnwritableNetworkError`` for a network the format's writer refused,
        ``SolveError`` with the reason the write failed otherwise, and
        ``SolveCancelledError`` once ``cancellation`` answers True."""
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
        self,
        project: str,
        name: str,
        *,
        file_format: str,
        version_id: VersionId | None = None,
        file_name: str | None = None,
    ) -> NetworkExport:
        """Pins the version: with no ``version_id``, the version that is current now. Refuses
        a missing project, network or version, and a format that no writer of the network's
        framework has. ``file_name`` is kept as given, so the caller gives the format's
        file extension; with none, the name is the network's with that extension."""
        owner = self.projects.get(project)
        record = owner.get_network_record(name, version_id=version_id)
        exportable = get_exportable_format(self.formats, file_format, record.framework_name)
        request = ExportRequest(
            project=owner.name,
            name=name,
            version_id=record.version.version_id,
            framework=exportable.framework,
            format=exportable.format,
            file_name=file_name or f"{name}{exportable.file_extension}",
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

    def has_file(self, exported: NetworkExport) -> bool:
        """False once a download or the start-up sweep deleted the file, so a client reads
        whether its download link still works."""
        outcome = exported.outcome
        if outcome is None or outcome.file_key is None:
            return False
        return self.space.has_file(exported.export_id)

    def discard_file(self, export_id: str) -> None:
        self.space.discard_file(export_id)

    def cancel(self, export_id: str) -> NetworkExport:
        """A cancelled export is answered as it is. Raises ``ExportNotFoundError`` for an
        unknown export, and ``ExportFinishedError`` for one that succeeded or failed. A
        running export stops its write, and nothing it left in the object store is kept."""
        status = self.store.mark_cancelled(export_id)
        if status is not ExportStatus.CANCELLED:
            raise ExportFinishedError(export_id, f"it has {status.value}")
        cancelled = self.store.get(export_id)
        try:
            self.executor.cancel_export(export_id)
        except Exception:
            logger.exception("the executor could not take export %r off its queue", export_id)
        self._discard_the_objects(export_id)
        return cancelled

    def mark_running(self, export_id: str) -> ExportStatus:
        status = self.store.mark_running(export_id)
        if status is not ExportStatus.RUNNING:
            self.space.discard_objects(export_id)
        return status

    def write_export_file(self, export_id: str) -> ExportOutcome | None:
        request = self.store.get(export_id).request
        try:
            self._write_file(export_id, request)
        except SolveCancelledError:
            logger.info("export %r was cancelled while it wrote its file", export_id)
            self.space.discard_objects(export_id)
            return None
        except Exception as failure:
            return _build_failure(export_id, failure)
        return ExportOutcome.build_success(self.space.build_file_key(export_id))

    def _discard_the_objects(self, export_id: str) -> None:
        """The export process holding an input file open on Windows refuses the delete; the
        write step and the start-up sweep delete what this skips."""
        try:
            self.space.discard_objects(export_id)
        except OSError:
            logger.warning(
                "could not yet delete the objects of export %r", export_id, exc_info=True
            )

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
        self.exporter.write_file(record, _ExportCancellation(self.store, export_id))

    def record_outcome(self, export_id: str, outcome: ExportOutcome) -> None:
        """A cancelled export keeps nothing, because its write may have finished before
        the cancel landed. A failed one keeps nothing either: it has no file, and a
        killed process can have left an unfinished write of one."""
        recorded = self.store.record_outcome(export_id, outcome)
        if recorded is RecordResult.CANCELLED or outcome.file_key is None:
            self.space.discard_objects(export_id)
            return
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


@dataclass(frozen=True)
class _ExportCancellation:
    """What the write step gives the export process, so a cancel recorded anywhere stops
    the write."""

    store: ExportStore
    export_id: str

    def is_cancelled(self) -> bool:
        try:
            return self.store.get(self.export_id).status is ExportStatus.CANCELLED
        except Exception:
            logger.warning(
                "could not read whether export %r is cancelled", self.export_id, exc_info=True
            )
            return False


def _build_failure(export_id: str, failure: Exception) -> ExportOutcome:
    reason = _find_reason(failure)
    if reason is None:
        logger.exception("export %r failed unexpectedly", export_id, exc_info=failure)
        return ExportOutcome.build_failure(ExportFailureReason.UNKNOWN, _UNEXPECTED_DETAIL)
    logger.info("export %r failed as %s: %s", export_id, reason.value, failure)
    return ExportOutcome.build_failure(
        reason, _build_detail(failure), problems=_build_problems(failure)
    )


def _build_problems(failure: Exception) -> tuple[LocatedMessage, ...]:
    """Each place in the network the writer refused. A writer that located none answers
    nothing, and ``detail`` then holds every word the export has."""
    return failure.problems if isinstance(failure, UnwritableNetworkError) else ()


def _build_detail(failure: Exception) -> str:
    if isinstance(failure, SolveError):
        return failure.detail or ""
    # A KeyError's str() is the repr of its message.
    if isinstance(failure, KeyError) and failure.args:
        return str(failure.args[0])
    return str(failure)


def _find_reason(failure: Exception) -> ExportFailureReason | None:
    if isinstance(failure, UnwritableNetworkError):
        return ExportFailureReason.NETWORK_FILE_UNWRITABLE
    if isinstance(failure, SolveError):
        if failure.reason is FailureReason.OUT_OF_MEMORY:
            return ExportFailureReason.OUT_OF_MEMORY
        return ExportFailureReason.NETWORK_FILE_UNWRITABLE
    for error_type, reason in _REASON_BY_ERROR:
        if isinstance(failure, error_type):
            return reason
    return None
