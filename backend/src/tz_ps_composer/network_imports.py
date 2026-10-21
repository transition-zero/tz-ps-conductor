from __future__ import annotations

import logging
from collections.abc import Iterable, Mapping
from dataclasses import dataclass
from pathlib import Path, PureWindowsPath
from typing import NamedTuple

from tz_ps_datawarehouse import (
    AttachmentsTooLargeError,
    ImportStore,
    NetworkAlreadyExistsError,
    ProjectNotFoundError,
)
from tz_ps_models import (
    Framework,
    ImportFailureReason,
    ImportOutcome,
    ImportRequest,
    InvalidNetworkValuesError,
    NetworkFileWarning,
    NetworkImport,
    NetworkKey,
    UnknownFrameworkError,
    VersionId,
)
from tz_ps_ports import ImportExecutor, LoadFailureReason, NetworkLoadError, SeriesFileLoader

from tz_ps_composer.dependencies import get_file_loader
from tz_ps_composer.errors import TooManySeriesFilesError, UnsupportedImportFileError
from tz_ps_composer.import_staging import ImportStagingSpace
from tz_ps_composer.logging_config import NetworkFileWarningHandler, add_log_handler
from tz_ps_composer.project import ProjectFactory

logger = logging.getLogger(__name__)

# First match wins, so a typed error sits above the ValueError it may descend from. A
# ValueError or TypeError left over is a file that reads but that the framework cannot
# model, such as one whose snapshots are a MultiIndex.
_REASON_BY_ERROR: tuple[
    tuple[type[Exception] | tuple[type[Exception], ...], ImportFailureReason], ...
] = (
    (NetworkLoadError, ImportFailureReason.NETWORK_FILE_UNREADABLE),
    (NetworkAlreadyExistsError, ImportFailureReason.NETWORK_EXISTS),
    (ProjectNotFoundError, ImportFailureReason.PROJECT_NOT_FOUND),
    (InvalidNetworkValuesError, ImportFailureReason.INVALID_NETWORK_VALUES),
    ((ValueError, TypeError), ImportFailureReason.NETWORK_FILE_UNREADABLE),
)
_YAML_SUFFIXES = frozenset({".yaml", ".yml"})
_UNEXPECTED_DETAIL = "the import failed unexpectedly; the server log holds the cause"
_DISPATCH_DETAIL = "the import could not be queued to run"


class UploadedFile(NamedTuple):
    file_name: str
    chunks: Iterable[bytes]


@dataclass(frozen=True)
class NetworkImports:
    projects: ProjectFactory
    store: ImportStore
    staging: ImportStagingSpace
    executor: ImportExecutor

    def submit(
        self,
        project: str,
        name: str,
        chunks: Iterable[bytes],
        *,
        framework: str,
        file_name: str,
        max_bytes: int,
        title: str | None = None,
        description: str | None = None,
        series_files: Iterable[UploadedFile] = (),
    ) -> NetworkImport:
        """Refuses what can be refused before a byte is staged: a YAML file, a missing
        project, a name the project holds, and a framework with no registration or no file
        reader. The name is checked again when the import runs, since another write may
        take it.

        ``series_files`` is read once the file is staged, and holds at most one: the series
        file the document names. It is read to its end before the import is recorded, so a
        form that refuses a part after the series file stages and records nothing."""
        _validate_importable_file_name(file_name)
        _validate_importable_framework(framework)
        owner = self.projects.get(project)
        if owner.has_network(name):
            raise NetworkAlreadyExistsError(NetworkKey(project=owner.name, name=name))
        staged = [self.staging.write_staged_file(chunks, max_bytes=max_bytes)]
        try:
            series = self._write_staged_series_file(series_files, max_bytes, staged)
            request = ImportRequest(
                project=owner.name,
                name=name,
                framework=framework,
                # Splits on both separators, for a client that sends the whole path.
                file_name=PureWindowsPath(file_name).name,
                staged_file=staged[0],
                title=title,
                description=description,
                staged_series_file=None if series is None else staged[1],
                series_file_name=None if series is None else PureWindowsPath(series).name,
            )
            submitted = self.store.submit(request)
        except BaseException:
            for staged_file in staged:
                self.staging.discard(staged_file)
            raise
        return self._dispatch(submitted)

    def can_import_series_file(self, framework: str) -> bool:
        """Whether the framework's reader takes a series file beside the document. A
        framework with no reader takes none, and ``submit`` refuses it."""
        try:
            return isinstance(get_file_loader(framework), SeriesFileLoader)
        except ImportError:
            return False

    def _write_staged_series_file(
        self, series_files: Iterable[UploadedFile], max_bytes: int, staged: list[str]
    ) -> str | None:
        """Appends the staged name to ``staged``, so a failure later discards it."""
        uploads = iter(series_files)
        uploaded = next(uploads, None)
        if uploaded is None:
            return None
        staged.append(self.staging.write_staged_file(uploaded.chunks, max_bytes=max_bytes))
        if next(uploads, None) is not None:
            raise TooManySeriesFilesError()
        return uploaded.file_name

    def get(self, import_id: str) -> NetworkImport:
        return self.store.get(import_id)

    def mark_running(self, import_id: str) -> None:
        self.store.mark_running(import_id)

    def import_staged_file(self, import_id: str) -> ImportOutcome:
        request = self.store.get(import_id).request
        path = self.staging.build_path(request.staged_file)
        warnings: list[NetworkFileWarning] = []
        try:
            with add_log_handler(NetworkFileWarningHandler(warnings)):
                saved = self._save_network(import_id, request, path)
        except Exception as failure:
            return _build_failure(import_id, failure, self._list_uploads(request), tuple(warnings))
        return ImportOutcome.build_success(saved, warnings=tuple(warnings))

    def _list_uploads(self, request: ImportRequest) -> dict[Path, str]:
        """Each staged file's path, with the name it was uploaded under."""
        uploads = {self.staging.build_path(request.staged_file): request.file_name}
        if request.staged_series_file is not None and request.series_file_name is not None:
            uploads[self.staging.build_path(request.staged_series_file)] = request.series_file_name
        return uploads

    def _save_network(self, import_id: str, request: ImportRequest, path: Path) -> VersionId:
        """A replay after a stop between the save and the step's checkpoint finds the
        network it saved, and answers that version rather than ``network-exists``."""
        project = self.projects.get(request.project)
        series = request.staged_series_file
        try:
            return project.import_network(
                request.name,
                path,
                framework=request.framework,
                title=request.title or f"Import {request.file_name}",
                description=request.description or "",
                import_id=import_id,
                file_name=request.file_name,
                series_file=None if series is None else self.staging.build_path(series),
                series_file_name=request.series_file_name,
            ).version_id
        except NetworkAlreadyExistsError:
            first = project.list_versions(request.name)[0]
            if first.authoring_import_id != import_id:
                raise
            logger.info("import %r found the network it saved before it stopped", import_id)
            return first.version_id
        except AttachmentsTooLargeError as over:
            # The reader cannot know the cap, so the warehouse's refusal of the first
            # version is the import's refusal of the file.
            raise NetworkLoadError(
                LoadFailureReason.UNREADABLE_CONTENT,
                f"carried-data-too-large: the data the import carries holds "
                f"{over.total_bytes} bytes, over the cap of {over.cap_bytes} bytes",
            ) from over

    def record_outcome(self, import_id: str, outcome: ImportOutcome) -> None:
        request = self.store.get(import_id).request
        self.store.record_outcome(import_id, outcome)
        self.staging.discard(request.staged_file)
        if request.staged_series_file is not None:
            self.staging.discard(request.staged_series_file)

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


def _validate_importable_file_name(file_name: str) -> None:
    # Staging gives every upload the suffix .nc, so a model.yaml would reach the reader as
    # NetCDF and fail with a parse error that does not say why. It is refused by name.
    if PureWindowsPath(file_name).suffix.lower() in _YAML_SUFFIXES:
        raise UnsupportedImportFileError(PureWindowsPath(file_name).name)


def _validate_importable_framework(framework: str) -> None:
    Framework.validate_framework_name(framework)
    try:
        get_file_loader(framework)
    except ImportError as missing:
        raise UnknownFrameworkError(f"framework {framework!r} has no file reader installed") from (
            missing
        )


def _build_failure(
    import_id: str,
    failure: Exception,
    uploads: Mapping[Path, str],
    warnings: tuple[NetworkFileWarning, ...],
) -> ImportOutcome:
    for error_types, reason in _REASON_BY_ERROR:
        if isinstance(failure, error_types):
            logger.info("import %r failed as %s: %s", import_id, reason.value, failure)
            return ImportOutcome.build_failure(
                reason,
                _build_detail(failure, uploads),
                load_failure_reason=_find_load_failure_reason(failure),
                warnings=warnings,
            )
    logger.exception("import %r failed unexpectedly", import_id, exc_info=failure)
    return ImportOutcome.build_failure(
        ImportFailureReason.UNKNOWN, _UNEXPECTED_DETAIL, warnings=warnings
    )


def _build_detail(failure: Exception, uploads: Mapping[Path, str]) -> str:
    """Names each file as it was uploaded: a staged path is the server's own business."""
    # A KeyError's str() is the repr of its message.
    text = str(failure.args[0]) if isinstance(failure, KeyError) and failure.args else str(failure)
    for path, file_name in uploads.items():
        # An OSError's str() holds repr(filename), which doubles each backslash. The staged
        # name alone is replaced last, for a reader that names a file without its directory.
        renderings = (repr(str(path))[1:-1], str(path), path.as_posix(), path.name)
        for rendering in dict.fromkeys(renderings):
            text = text.replace(rendering, file_name)
    return text


def _find_load_failure_reason(failure: Exception) -> str | None:
    return failure.reason.value if isinstance(failure, NetworkLoadError) else None
