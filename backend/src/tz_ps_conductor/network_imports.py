from __future__ import annotations

import logging
from collections.abc import Iterable, Iterator
from contextlib import contextmanager
from dataclasses import dataclass, field
from pathlib import Path, PureWindowsPath

from pydantic import ValidationError
from tz_ps_datawarehouse import (
    ImportStore,
    NetworkAlreadyExistsError,
    NetworkNotFoundError,
    ProjectNotFoundError,
    VersionConflictError,
)
from tz_ps_models import (
    Framework,
    ImportFailureReason,
    ImportOutcome,
    ImportRequest,
    ImportStatus,
    Inconsistency,
    InvalidDimensionsError,
    InvalidNetworkFileError,
    InvalidNetworkValuesError,
    LocatedMessage,
    NetworkFileWarning,
    NetworkImport,
    NetworkKey,
    RecordResult,
    UnresolvedReference,
    VersionId,
    VersionInfo,
)
from tz_ps_models.network_import import (
    build_dimension_problems,
    build_message_text,
    build_sentence,
)
from tz_ps_models.validation_summary import build_validation_summary
from tz_ps_ports import (
    ImportExecutor,
    LoadFailureReason,
    NetworkFileFormat,
    NetworkLoadError,
    ScheduledJobSubmitter,
)

from tz_ps_conductor.dependencies import get_network_file_formats
from tz_ps_conductor.errors import ImportFinishedError, UnsupportedImportFileError
from tz_ps_conductor.import_staging import ImportStagingSpace
from tz_ps_conductor.logging_config import NetworkFileWarningHandler, add_log_handler
from tz_ps_conductor.network import Network
from tz_ps_conductor.network_file_formats import get_importable_format
from tz_ps_conductor.project import Project, ProjectFactory, run_in_project
from tz_ps_conductor.tidy_up_jobs import QUERY_ANSWERS_JOB, SERIES_AGGREGATES_JOB

logger = logging.getLogger(__name__)

# First match wins, so a typed error sits above the ValueError it may descend from. A
# ValueError or TypeError left over is a file that read and then stopped the reader at a
# fault it reports as no problem of its own.
_REASON_BY_ERROR: tuple[
    tuple[type[Exception] | tuple[type[Exception], ...], ImportFailureReason], ...
] = (
    (NetworkLoadError, ImportFailureReason.NETWORK_FILE_UNREADABLE),
    (NetworkAlreadyExistsError, ImportFailureReason.NETWORK_EXISTS),
    (ProjectNotFoundError, ImportFailureReason.PROJECT_NOT_FOUND),
    (
        (InvalidNetworkValuesError, InvalidNetworkFileError, InvalidDimensionsError),
        ImportFailureReason.INVALID_NETWORK_VALUES,
    ),
    ((ValueError, TypeError), ImportFailureReason.NETWORK_FILE_UNREADABLE),
)
_UNEXPECTED_DETAIL = "the import failed unexpectedly; the server log holds the cause"
_DISPATCH_DETAIL = "the import could not be queued to run"
MAX_KEPT_WARNINGS = 500

_INCONSISTENT_VALUE = "value-inconsistent"
_UNRESOLVED_REFERENCE = "reference-unresolved"

# The server writes every word a client shows, so no frontend turns a slug or a reason
# into words.
_REMEDY_BY_PROBLEM = {
    _INCONSISTENT_VALUE: "Correct the value in the file, then import it again.",
    _UNRESOLVED_REFERENCE: "Add the component it names to the file, or point the value at "
    "one the file holds. Then import it again.",
}

_DIAGNOSIS_BY_LOAD_FAILURE: dict[LoadFailureReason, str] = {
    LoadFailureReason.FILE_NOT_FOUND: "The server no longer has the file that you uploaded.",
    LoadFailureReason.PERMISSION_DENIED: "The server has the file that you uploaded, "
    "but it cannot open it.",
    LoadFailureReason.NOT_A_FILE: "The upload did not reach the server as one file.",
    LoadFailureReason.UNREADABLE_CONTENT: "The server could not read this file as a file "
    "in this format.",
    LoadFailureReason.LOAD_FAILED: "The server read the file, but it found no network "
    "of this format in it.",
}

_REMEDY_BY_LOAD_FAILURE: dict[LoadFailureReason, str] = {
    LoadFailureReason.FILE_NOT_FOUND: "Upload the file again.",
    LoadFailureReason.PERMISSION_DENIED: "Upload the file again. If the next import also "
    "fails, tell your administrator.",
    LoadFailureReason.NOT_A_FILE: "Upload one network file. Do not upload a folder or a "
    "web address.",
    LoadFailureReason.UNREADABLE_CONTENT: "Check that the file is complete and that you "
    "chose the correct format. Then upload the file again.",
    LoadFailureReason.LOAD_FAILED: "Choose the format that matches the file, or upload a "
    "file that holds a network.",
}


@dataclass
class _HeldRead:
    """What the read step keeps for the save step: the network, and the warnings both log."""

    network: Network | None = None
    warnings: list[NetworkFileWarning] = field(default_factory=list)
    dropped_warnings: int = 0

    @contextmanager
    def add_warning_collector(self) -> Iterator[None]:
        # One collector for each step, as it takes only the records of its own thread.
        collector = NetworkFileWarningHandler(self.warnings, MAX_KEPT_WARNINGS)
        try:
            with add_log_handler(collector):
                yield
        finally:
            self.dropped_warnings += collector.dropped


def _find_version_saved_by(project: Project, name: str, import_id: str) -> VersionId | None:
    try:
        versions = project.list_versions(name)
    except NetworkNotFoundError:
        return None
    if not versions or versions[0].authoring_import_id != import_id:
        return None
    return versions[0].version_id


@dataclass(frozen=True)
class NetworkImports:
    projects: ProjectFactory
    store: ImportStore
    staging: ImportStagingSpace
    executor: ImportExecutor
    jobs: ScheduledJobSubmitter
    # Process-local: a step in another process, or after a restart, reads the file again.
    _held_reads: dict[str, _HeldRead] = field(
        default_factory=dict, init=False, repr=False, compare=False
    )

    def submit(
        self,
        project: str,
        name: str,
        chunks: Iterable[bytes],
        *,
        file_format: str,
        file_name: str,
        max_bytes: int | None,
        title: str | None = None,
        description: str | None = None,
        network_description: str | None = None,
    ) -> NetworkImport:
        """Refuses what can be refused before a byte is staged: a format the server cannot
        import over HTTP, a format whose framework has no registration, a file name that
        does not end as the format does, a missing project and a name the project holds.
        The name is checked again when the import runs, since another write may take it."""
        importable = _find_importable_format(file_format)
        _validate_the_name_ends_as_the_format_does(file_name, importable)
        owner = run_in_project(self.projects, project, lambda owner: owner)
        if owner.has_network(name):
            raise NetworkAlreadyExistsError(NetworkKey(project=owner.name, name=name))
        staged_file = self.staging.write_staged_file(
            chunks, max_bytes=max_bytes, file_extension=importable.file_extension
        )
        try:
            request = ImportRequest(
                project=owner.name,
                name=name,
                framework=importable.framework,
                format=importable.format,
                # Splits on both separators, for a client that sends the whole path.
                file_name=PureWindowsPath(file_name).name,
                staged_file=staged_file,
                title=title,
                description=description,
                network_description=network_description,
            )
            submitted = self.store.submit(request)
        except BaseException:
            self.staging.discard(staged_file)
            raise
        return self._dispatch(submitted)

    def get(self, import_id: str) -> NetworkImport:
        return self.store.get(import_id)

    def cancel(self, import_id: str) -> NetworkImport:
        """A cancelled import is answered as it is. Raises ImportNotFoundError for an
        unknown import, and ImportFinishedError for one that succeeded or failed, or whose
        saved network holds a version another write added. A running import stops before
        its next step, and deletes a network it saved."""
        current = self.store.get(import_id)
        if current.status is ImportStatus.RUNNING and self._has_foreign_version(
            import_id, current.request
        ):
            raise ImportFinishedError(
                import_id,
                f"network {current.request.name!r} holds a version written since the import "
                "saved it",
            )
        status = self.store.mark_cancelled(import_id)
        if status is not ImportStatus.CANCELLED:
            raise ImportFinishedError(import_id, f"it has {status.value}")
        cancelled = self.store.get(import_id)
        try:
            self.executor.cancel_import(import_id)
        except Exception:
            logger.exception("the executor could not take import %r off its queue", import_id)
        self._discard_staged_file(cancelled.request.staged_file)
        return cancelled

    def mark_running(self, import_id: str) -> ImportStatus:
        return self._stop_unless_running(import_id, self.store.mark_running(import_id))

    def mark_saving(self, import_id: str) -> ImportStatus:
        return self._stop_unless_running(import_id, self.store.mark_saving(import_id))

    def read_staged_file(self, import_id: str) -> ImportOutcome | None:
        request = self.store.get(import_id).request
        read = _HeldRead()
        try:
            with read.add_warning_collector():
                read.network = self._read_network(request)
        except Exception as failure:
            return self._build_failure(import_id, failure, request, read)
        self._held_reads[import_id] = read
        return None

    def save_read_network(self, import_id: str) -> ImportOutcome:
        request = self.store.get(import_id).request
        read = self._held_reads.pop(import_id, None) or _HeldRead()
        try:
            with read.add_warning_collector():
                if read.network is None:
                    read.network = self._read_network(request)
                saved = self._save_network(import_id, request, read.network)
        except Exception as failure:
            return self._build_failure(import_id, failure, request, read)
        return ImportOutcome.build_success(
            saved, warnings=tuple(read.warnings), dropped_warnings=read.dropped_warnings
        )

    def _read_network(self, request: ImportRequest) -> Network:
        return Network.load_uploaded_network_file(
            request.format,
            self._build_path(request),
            name=request.name,
            file_name=request.file_name,
        )

    def _build_path(self, request: ImportRequest) -> Path:
        return self.staging.build_path(request.staged_file)

    def _build_failure(
        self, import_id: str, failure: Exception, request: ImportRequest, read: _HeldRead
    ) -> ImportOutcome:
        return _build_failure(
            import_id,
            failure,
            request,
            self._build_path(request),
            tuple(read.warnings),
            read.dropped_warnings,
        )

    def _save_network(self, import_id: str, request: ImportRequest, network: Network) -> VersionId:
        """A replay after a stop between the save and the step's checkpoint finds the
        network it saved, and answers that version rather than ``network-exists``."""
        return run_in_project(
            self.projects,
            request.project,
            lambda project: self._add_imported_network(project, import_id, request, network),
        )

    def _add_imported_network(
        self, project: Project, import_id: str, request: ImportRequest, network: Network
    ) -> VersionId:
        if request.network_description:
            network.description = request.network_description
        try:
            return project.add_imported_network(
                network,
                title=request.title or f"Import {request.file_name}",
                description=request.description or "",
                import_id=import_id,
            ).version_id
        except (NetworkAlreadyExistsError, InvalidDimensionsError):
            # A replay checks the labels again before it reaches the network it saved, and
            # the limit may have been lowered since.
            saved = _find_version_saved_by(project, request.name, import_id)
            if saved is None:
                raise
            logger.info("import %r found the network it saved before it stopped", import_id)
            return saved

    def record_outcome(self, import_id: str, outcome: ImportOutcome) -> None:
        # A step that raised after the read leaves the network held.
        self._held_reads.pop(import_id, None)
        request = self.store.get(import_id).request
        recorded = self.store.record_outcome(import_id, outcome)
        # Even a failure may follow a save: a replayed save step finds the staged file the
        # cancel deleted, and fails.
        if recorded is RecordResult.CANCELLED:
            self._discard_network_of_cancelled(import_id, request)
        self.staging.discard(request.staged_file)
        if outcome.status is ImportStatus.SUCCEEDED:
            self._submit_the_jobs_the_new_version_leaves_due()

    def _submit_the_jobs_the_new_version_leaves_due(self) -> None:
        """The new version holds no stored answer and no aggregates file, so both jobs have
        work. DBOS refuses a trigger in a workflow body, so this runs in the outcome step."""
        self.jobs.submit_scheduled_job(QUERY_ANSWERS_JOB)
        self.jobs.submit_scheduled_job(SERIES_AGGREGATES_JOB)

    def discard_cancelled_network(self, import_id: str) -> None:
        cancelled = self.store.get(import_id)
        if cancelled.status is ImportStatus.CANCELLED:
            self._discard_network_of_cancelled(import_id, cancelled.request)

    def _discard_network_of_cancelled(self, import_id: str, request: ImportRequest) -> None:
        self._delete_saved_network(import_id, request)
        self.store.mark_cleaned_up(import_id)

    def _stop_unless_running(self, import_id: str, status: ImportStatus) -> ImportStatus:
        if status is not ImportStatus.RUNNING:
            self._held_reads.pop(import_id, None)
            self._discard_staged_file(self.store.get(import_id).request.staged_file)
        return status

    def _discard_staged_file(self, staged_file: str) -> None:
        """A reader holding the file open on Windows refuses the delete; the import then
        deletes it at its next step."""
        try:
            self.staging.discard(staged_file)
        except OSError:
            logger.warning("could not yet delete staged file %r", staged_file, exc_info=True)

    def _read_versions(self, request: ImportRequest) -> list[VersionInfo]:
        return self.projects.get(request.project).list_versions(request.name)

    def _has_foreign_version(self, import_id: str, request: ImportRequest) -> bool:
        try:
            saved, foreign = _find_version_writers(import_id, self._read_versions(request))
        except (ProjectNotFoundError, NetworkNotFoundError):
            return False
        return saved and foreign

    def _delete_saved_network(self, import_id: str, request: ImportRequest) -> None:
        """Every version the check read is this import's, which writes one, so the delete
        is guarded on the last and on this import having written it; a version written
        between the two, or a network deleted and added again under the name, is kept.
        The current version alone is enough: a version added to the import's moves the
        current version from it, as a run's save does from the version it built on."""
        try:
            versions = self._read_versions(request)
            saved, foreign = _find_version_writers(import_id, versions)
            if not saved:
                return
            if not foreign:
                self.projects.get(request.project).delete_network(
                    request.name,
                    expected_version_id=versions[-1].version_id,
                    expected_import_id=import_id,
                )
                logger.info("cancelled import %r deleted the network it saved", import_id)
                return
        except VersionConflictError:
            pass
        except (ProjectNotFoundError, NetworkNotFoundError):
            logger.info("the network cancelled import %r saved is already gone", import_id)
            return
        logger.warning(
            "cancelled import %r kept network %r, which another write changed since the import "
            "saved it",
            import_id,
            request.name,
        )

    def _dispatch(self, submitted: NetworkImport) -> NetworkImport:
        try:
            self.executor.submit_import(submitted.import_id)
        except Exception:
            logger.exception("the executor did not accept import %r", submitted.import_id)
            failure = ImportOutcome.build_failure(
                ImportFailureReason.DISPATCH_ERROR, _DISPATCH_DETAIL
            )
            self.record_outcome(submitted.import_id, failure)
            return self.store.get(submitted.import_id)
        return submitted


def _find_version_writers(import_id: str, versions: list[VersionInfo]) -> tuple[bool, bool]:
    """Whether the network holds a version this import wrote, and whether it holds one
    any other write added."""
    written = [version.authoring_import_id == import_id for version in versions]
    return any(written), not all(written)


def _validate_the_name_ends_as_the_format_does(
    file_name: str, importable: NetworkFileFormat
) -> None:
    # The staged file takes this extension, so a name that does not match would reach the
    # reader renamed, and fail with a parse error that does not say why.
    if PureWindowsPath(file_name).suffix.lower() != importable.file_extension.lower():
        raise UnsupportedImportFileError(PureWindowsPath(file_name).name, importable.file_extension)


def _find_importable_format(file_format: str) -> NetworkFileFormat:
    importable = get_importable_format(get_network_file_formats(), file_format)
    Framework.validate_framework_name(importable.framework)
    return importable


def _build_failure(
    import_id: str,
    failure: Exception,
    request: ImportRequest,
    path: Path,
    warnings: tuple[NetworkFileWarning, ...],
    dropped_warnings: int,
) -> ImportOutcome:
    for error_types, reason in _REASON_BY_ERROR:
        if isinstance(failure, error_types):
            logger.info("import %r failed as %s: %s", import_id, reason.value, failure)
            return ImportOutcome.build_failure(
                reason,
                _build_detail(failure, request, path),
                load_failure_reason=_find_load_failure_reason(failure),
                problems=_build_problems(failure),
                warnings=warnings,
                dropped_warnings=dropped_warnings,
            )
    logger.exception("import %r failed unexpectedly", import_id, exc_info=failure)
    return ImportOutcome.build_failure(
        ImportFailureReason.UNKNOWN,
        _UNEXPECTED_DETAIL,
        warnings=warnings,
        dropped_warnings=dropped_warnings,
    )


def _build_problems(failure: Exception) -> tuple[LocatedMessage, ...]:
    if isinstance(failure, InvalidNetworkFileError):
        return failure.problems
    if isinstance(failure, InvalidNetworkValuesError):
        return tuple(_build_problem(problem) for problem in failure.problems)
    if isinstance(failure, InvalidDimensionsError):
        return build_dimension_problems(failure.problems)
    return ()


def _build_problem(problem: UnresolvedReference | Inconsistency) -> LocatedMessage:
    is_unresolved = isinstance(problem, UnresolvedReference)
    slug = _UNRESOLVED_REFERENCE if is_unresolved else _INCONSISTENT_VALUE
    return LocatedMessage(
        type=slug,
        component_type=problem.component_type,
        name=problem.name,
        attribute=problem.attribute,
        message=build_message_text(build_sentence(problem.message), _REMEDY_BY_PROBLEM[slug]),
    )


def _build_detail(failure: Exception, request: ImportRequest, path: Path) -> str:
    """Names the file as it was uploaded: the staged path is the server's own business."""
    text = _build_failure_text(failure)
    # An OSError's str() holds repr(filename), which doubles each backslash.
    for rendering in dict.fromkeys((repr(str(path))[1:-1], str(path), path.as_posix())):
        text = text.replace(rendering, request.file_name)
    return text


def _build_failure_text(failure: Exception) -> str:
    if isinstance(failure, ValidationError):
        return build_validation_summary(failure)
    if isinstance(failure, NetworkLoadError):
        return _build_load_failure_text(failure)
    # A KeyError's str() is the repr of its message.
    return str(failure.args[0]) if isinstance(failure, KeyError) and failure.args else str(failure)


def _build_load_failure_text(failure: NetworkLoadError) -> str:
    diagnosis = _DIAGNOSIS_BY_LOAD_FAILURE[failure.reason]
    said = _find_detail_in_words(failure.detail)
    if said:
        diagnosis = build_message_text(diagnosis, build_sentence(said))
    return build_message_text(diagnosis, _REMEDY_BY_LOAD_FAILURE[failure.reason])


def _find_detail_in_words(detail: str | None) -> str | None:
    """A detail of one word is a token a caller branches on, such as ``not_pypsa`` or an
    errno name, and never words for a user."""
    said = (detail or "").strip()
    return said if " " in said else None


def _find_load_failure_reason(failure: Exception) -> str | None:
    return failure.reason.value if isinstance(failure, NetworkLoadError) else None
