"""All subclass ValueError, so callers catching that keep working."""

from __future__ import annotations

from pathlib import Path
from typing import TYPE_CHECKING, Literal, NamedTuple

from tz_ps_models import ComponentKey, NetworkKey, Referrer, SeriesIdentity

if TYPE_CHECKING:
    # Imported for the annotation alone, so the type keeps one public path at runtime too.
    from tz_ps_models.errors import AttributeFailure


class ComposerError(ValueError): ...


class InvalidConfigError(ComposerError): ...


class InvalidComponentAttributesError(ComposerError):
    def __init__(self, message: str, failures: tuple[AttributeFailure, ...] = ()) -> None:
        super().__init__(message)
        self.failures = failures


class DuplicateComponentError(ComposerError): ...


class TelemetryProviderAlreadySetError(ComposerError): ...


class TelemetryConfigConflictError(ComposerError): ...


class NoRuntimeToProvisionError(ComposerError):
    """The framework has no installed solver, or its solver is not a ``Provisioner``."""


class ProvisioningFailedError(ComposerError): ...


class ComponentNotFoundError(ComposerError): ...


class SeriesNotFoundError(ComposerError): ...


class SeriesValuesNotReadError(ComposerError):
    """Raised when a network read without its series' values is asked for one, or for a save
    that would need one."""


_SERIES_NAMED_IN_A_MESSAGE = 5


class TimestepsHaveSeriesError(ComposerError):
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


class TimestepsSliceRefusedError(ComposerError):
    def __init__(self, refused: tuple[RefusedTimestep, ...]) -> None:
        super().__init__(
            "the timesteps cannot be sliced: " + "; ".join(label.reason for label in refused)
        )
        self.refused = refused


TimeAxisField = Literal["resolution", "timesteps"]


class TimeAxisRefusedError(ComposerError):
    """``field`` names whichever of the two holds ``value``."""

    def __init__(self, field: TimeAxisField, value: str, reason: str) -> None:
        super().__init__(f"the time axis cannot be set: {reason}")
        self.field = field
        self.value = value
        self.reason = reason


class ComponentHasReferrersError(ComposerError):
    def __init__(self, component: ComponentKey, referrers: tuple[Referrer, ...]) -> None:
        super().__init__(
            f"{component.component_type} {component.name!r} is still required by "
            + ", ".join(referrer.location for referrer in referrers)
        )
        self.component = component
        self.referrers = referrers


class ProjectMismatchError(ComposerError): ...


class MalformedSeriesChangeError(ComposerError):
    def __init__(self, key: NetworkKey, reason: str) -> None:
        super().__init__(
            f"the series change for project {key.project!r}, name {key.name!r} cannot be "
            f"read: {reason}"
        )
        self.key = key


class NetworkNotSolvedError(ComposerError):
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


class TooManySeriesFilesError(ComposerError):
    """An import was given more than one series file. The HTTP form refuses a second
    series part itself, so only a Python caller reaches this."""

    def __init__(self) -> None:
        super().__init__("an import takes one series file, and more than one was given")


class UnsupportedImportFileError(ComposerError):
    """An uploaded file of a kind an import never reads. ``file_name`` is the name the
    client sent."""

    def __init__(self, file_name: str) -> None:
        super().__init__(
            f"{file_name!r} is a YAML file; upload a NetCDF file (.nc) instead. A model.yaml "
            "can name other files and imports on the server's disk, so it is read from "
            "Python only"
        )
        self.file_name = file_name


class FileTooLargeError(ComposerError):
    def __init__(self, max_bytes: int) -> None:
        super().__init__(f"the file is larger than the {max_bytes} bytes an import takes")
        self.max_bytes = max_bytes


class StorageRootInUseError(ComposerError):
    def __init__(self, root: Path) -> None:
        super().__init__(
            f"Composer is already running on the storage root {root}; stop that "
            "process, or use another root"
        )
        self.root = root


class MeasuresNotWorkedOutError(ComposerError):
    def __init__(self, framework: str) -> None:
        super().__init__(f"the {framework} solver cannot work out the measures of a run")
        self.framework = framework
