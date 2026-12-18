"""All subclass ValueError, so callers catching that keep working."""

from __future__ import annotations

from collections.abc import Iterable, Mapping
from pathlib import Path
from typing import TYPE_CHECKING, NamedTuple

from tz_ps_models import (
    ComponentKey,
    ConstraintProblem,
    InvalidDimensionsError,
    NetworkKey,
    Referrer,
    SeriesIdentity,
)

if TYPE_CHECKING:
    # Imported for the annotation alone, so the type keeps one public path at runtime too.
    from tz_ps_models.errors import AttributeFailure


class ConductorError(ValueError): ...


class InvalidConfigError(ConductorError): ...


class InvalidComponentAttributesError(ConductorError):
    def __init__(self, message: str, failures: tuple[AttributeFailure, ...] = ()) -> None:
        super().__init__(message)
        self.failures = failures


class SourceNameRefusedError(ConductorError): ...


class DuplicateComponentError(ConductorError): ...


class TelemetryProviderAlreadySetError(ConductorError): ...


class TelemetryConfigConflictError(ConductorError): ...


class ComponentNotFoundError(ConductorError): ...


class SeriesNotFoundError(ConductorError): ...


class SeriesTimestepsMismatchError(ConductorError):
    """The two versions lack a common time axis for a series value comparison."""


class SeriesValuesNotReadError(ConductorError):
    """Raised when a network read without its series' values is asked for one, or for a save
    that would need one."""


class ComponentsNotReadError(ConductorError):
    """Raised for a save that would need a component the network did not read: it holds part
    of the network, so it cannot say what a removal would leave naming nothing."""


class ComponentEditRefusedError(ConductorError):
    """Raised for a batch of component edits that was refused, carrying what refused it.

    ``edit_index`` names the edit that was refused, for a refusal that belongs to one.
    ``written_by`` names the edit that wrote each component, for a refusal that belongs to
    the network as a whole, so a caller can report each problem against the edit that
    caused it. A caller reads ``cause`` for the refusal itself, and reports it as it would
    report that error from any other call.
    """

    def __init__(
        self,
        cause: Exception,
        *,
        edit_index: int | None = None,
        written_by: Mapping[tuple[str, str], int] | None = None,
        read_version_id: str | None = None,
    ) -> None:
        super().__init__(str(cause))
        self.cause = cause
        self.edit_index = edit_index
        self.written_by: Mapping[tuple[str, str], int] = {} if written_by is None else written_by
        self.read_version_id = read_version_id


_SERIES_NAMED_IN_A_MESSAGE = 5


class TimestepsHaveSeriesError(ConductorError):
    """``series`` holds every input series in the way, so a caller can count them; the
    message names only the first few."""

    def __init__(self, series: tuple[SeriesIdentity, ...]) -> None:
        named = ", ".join(identity.identifier for identity in series[:_SERIES_NAMED_IN_A_MESSAGE])
        more = len(series) - _SERIES_NAMED_IN_A_MESSAGE
        super().__init__(
            f"{len(series)} input series are aligned to the timesteps ({named}"
            + (f" and {more} more" if more > 0 else "")
            + "), so while they are held the axis can only be sliced; remove them first "
            "to replace it"
        )
        self.series = series


class RefusedTimestep(NamedTuple):
    position: int | None
    """Where the label sits in the labels a slice was asked to keep; None when the
    refusal is of the whole list."""

    label: str
    reason: str


class TimestepsSliceRefusedError(ConductorError):
    def __init__(self, refused: tuple[RefusedTimestep, ...]) -> None:
        super().__init__(
            "the timesteps cannot be sliced: " + "; ".join(label.reason for label in refused)
        )
        self.refused = refused


class ComponentHasReferrersError(ConductorError):
    def __init__(self, component: ComponentKey, referrers: tuple[Referrer, ...]) -> None:
        super().__init__(
            f"{component.component_type} {component.name!r} is still required by "
            + ", ".join(referrer.location for referrer in referrers)
        )
        self.component = component
        self.referrers = referrers


class ProjectMismatchError(ConductorError): ...


class MalformedSeriesChangeError(ConductorError):
    def __init__(self, key: NetworkKey, reason: str) -> None:
        super().__init__(
            f"the series change for project {key.project!r}, name {key.name!r} cannot be "
            f"read: {reason}"
        )
        self.key = key


class SeriesFileRefusedError(ConductorError):
    """The message names the file by its name alone, never the folder it was read from."""

    def __init__(self, path: Path, reason: str) -> None:
        super().__init__(f"the series file {path.name!r} cannot be written: {reason}")
        self.path = path
        self.reason = reason


class UnreadableSeriesFileError(SeriesFileRefusedError): ...


class SeriesFileTimestepsMismatchError(SeriesFileRefusedError): ...


class SeriesFileNotANumberError(SeriesFileRefusedError): ...


class SeriesFileComponentNotFoundError(SeriesFileRefusedError): ...


class SeriesFileRepeatedComponentError(SeriesFileRefusedError): ...


class ComponentFileRefusedError(ConductorError):
    """The message names the file by its name alone, never the folder it was read from."""

    def __init__(self, path: Path, reason: str) -> None:
        super().__init__(f"the component file {path.name!r} cannot be read: {reason}")
        self.path = path
        self.reason = reason


class UnreadableComponentFileError(ComponentFileRefusedError): ...


class ComponentFileNameMissingError(ComponentFileRefusedError): ...


class ComponentFileUnknownAttributeError(ComponentFileRefusedError): ...


class ComponentFileRepeatedColumnError(ComponentFileRefusedError): ...


class ComponentFileRepeatedNameError(ComponentFileRefusedError): ...


class ComponentFileInvalidCellError(ComponentFileRefusedError): ...


class NetworkNotSolvedError(ConductorError):
    """No version of this network holds the results that were asked for.

    ``summary`` is the sentence alone, for a caller that must not repeat the Python-only
    ``remedy`` (an HTTP problem detail, say); ``str(error)`` keeps the remedy appended,
    since that is where it helps a Python caller.
    """

    def __init__(self, project: str, name: str, status: str, *, remedy: str = "") -> None:
        self.summary = (
            f"network {name!r} in project {project!r} has no results to report (status {status})"
        )
        super().__init__(f"{self.summary}. {remedy}" if remedy else self.summary)


class NetworkNotSavedError(ConductorError):
    def __init__(self, project: str, name: str) -> None:
        super().__init__(
            f"network {name!r} in project {project!r} has never been saved, so it holds no "
            "version; save it first"
        )
        self.project = project
        self.name = name


class UnsupportedImportFileError(ConductorError):
    """An uploaded file whose name does not end as the format it names does.
    ``file_name`` is the name the client sent."""

    def __init__(self, file_name: str, file_extension: str) -> None:
        super().__init__(f"{file_name!r} is not a {file_extension} file")
        self.file_name = file_name
        self.file_extension = file_extension


class UnknownFileFormatError(ConductorError):
    def __init__(self, file_format: str) -> None:
        super().__init__(f"this server cannot import network files in the format {file_format!r}")
        self.file_format = file_format


class UnknownExportFormatError(ConductorError):
    """Published under the problem slug of ``UnknownFileFormatError``."""

    def __init__(self, file_format: str, framework: str) -> None:
        super().__init__(
            f"this server cannot export a {framework} network in the format {file_format!r}"
        )
        self.file_format = file_format
        self.framework = framework


class NoResultsFormatError(ConductorError):
    def __init__(self, framework: str) -> None:
        super().__init__(
            f"this server has no file format that holds the results of a {framework} network"
        )
        self.framework = framework


class ExportNotSucceededError(ConductorError):
    def __init__(self, export_id: str, status: str) -> None:
        super().__init__(f"export {export_id!r} is {status}, so it has no file")
        self.export_id = export_id
        self.status = status


class ExportFinishedError(ConductorError):
    def __init__(self, export_id: str, reason: str) -> None:
        super().__init__(f"export {export_id!r} cannot be cancelled: {reason}")
        self.export_id = export_id
        self.reason = reason


class ExportFileGoneError(ConductorError):
    def __init__(self, export_id: str) -> None:
        super().__init__(
            f"the file of export {export_id!r} is gone: a download or a restart of the server "
            "deleted it; export the version again"
        )
        self.export_id = export_id


class FileTooLargeError(ConductorError):
    def __init__(self, max_bytes: int) -> None:
        super().__init__(f"the file is larger than the {max_bytes} bytes an import takes")
        self.max_bytes = max_bytes


class ImportFinishedError(ConductorError):
    def __init__(self, import_id: str, reason: str) -> None:
        super().__init__(f"import {import_id!r} cannot be cancelled: {reason}")
        self.import_id = import_id
        self.reason = reason


class StorageRootInUseError(ConductorError):
    def __init__(self, root: Path) -> None:
        super().__init__(
            f"Conductor is already running on the storage root {root}; stop that "
            "process, or use another root"
        )
        self.root = root


class MeasuresNotWorkedOutError(ConductorError):
    def __init__(self, framework: str) -> None:
        super().__init__(f"the {framework} solver cannot work out the measures of a run")
        self.framework = framework


class DerivedValuesNotSupportedError(ConductorError):
    def __init__(self, framework: str) -> None:
        super().__init__(f"derived values cannot be calculated on {framework} yet")
        self.framework = framework

    def __reduce__(self) -> tuple[type[DerivedValuesNotSupportedError], tuple[str]]:
        return (type(self), (self.framework,))


class RunValuesNotHeldError(ConductorError): ...


class QueryTooLargeError(ConductorError): ...


class ReadBudgetFullError(ConductorError):
    """The bytes a read asked for are not free, and the caller cannot wait for them."""


class InvalidValueQueryError(ConductorError):
    """A query the body's schema admits and the network refuses, such as a key its
    components do not hold. ``field`` is the body field at fault."""

    def __init__(self, field: str, message: str) -> None:
        super().__init__(message)
        self.field = field


class InvalidFormulaError(ConductorError):
    """A formula the expression language refuses. ``field`` is the body field that sent
    it."""

    def __init__(self, problems: tuple[ConstraintProblem, ...], field: str = "expression") -> None:
        super().__init__(problems[0].message)
        self.problems = problems
        self.field = field


class UnlabelledFormulaError(InvalidFormulaError):
    """A formula with no other problem that reads a result or a measure of a network that
    holds ``dimension`` and names no label of it."""

    def __init__(
        self,
        problems: tuple[ConstraintProblem, ...],
        dimension: str,
        field: str = "expression",
    ) -> None:
        super().__init__(problems, field)
        self.dimension = dimension


class ViewNotFoundError(ConductorError):
    def __init__(self, view_id: str) -> None:
        super().__init__(f"the network has no view {view_id!r}")


class ViewAlreadyExistsError(ConductorError):
    def __init__(self, name: str) -> None:
        super().__init__(f"the network already has a view named {name!r}")


class ViewTooLargeError(ConductorError):
    def __init__(self, size: int, maximum: int) -> None:
        super().__init__(f"the view holds {size} bytes as stored, over the {maximum} a view may")


class TooManyViewsError(ConductorError):
    def __init__(self, maximum: int) -> None:
        super().__init__(f"a network holds at most {maximum} views")


class LastViewError(ConductorError):
    def __init__(self, view_id: str) -> None:
        super().__init__(f"the view {view_id!r} is the network's only one, and a network keeps one")


class TooManyLabelsError(InvalidDimensionsError):
    """A dimension holds more labels than a save takes. ``Project`` lets a replay and an
    unchanged network past the limit by catching InvalidDimensionsError, so this stays
    one."""


class LabelRemovalProblem(NamedTuple):
    dimension: str
    key: str
    message: str


class InvalidLabelRemovalError(ConductorError):
    """An edit of the dimensions leaves out a label the network holds without naming it
    as removed, or names one as removed that it also sends."""

    def __init__(self, problems: Iterable[LabelRemovalProblem]) -> None:
        self.problems = tuple(problems)
        listed = "; ".join(problem.message for problem in self.problems)
        super().__init__(f"label removal refused: {listed}")


class ViewOrderMismatchError(ConductorError):
    def __init__(self, held: int) -> None:
        super().__init__(f"the order must name each of the network's {held} view(s) once")
