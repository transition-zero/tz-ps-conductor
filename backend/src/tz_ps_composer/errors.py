"""All subclass ValueError, so callers catching that keep working."""

from __future__ import annotations

from typing import NamedTuple

from tz_ps_models import ComponentKey, NetworkKey, Referrer


class ComposerError(ValueError): ...


class InvalidConfigError(ComposerError): ...


class AttributeFailure(NamedTuple):
    """One attribute a framework refused, and why."""

    attribute: str
    """The dotted path within the attributes, carrying no transport prefix: this layer
    does not know that the attributes arrived in a request body."""

    message: str


class InvalidComponentAttributesError(ComposerError):
    def __init__(self, message: str, failures: tuple[AttributeFailure, ...] = ()) -> None:
        super().__init__(message)
        self.failures = failures


class DuplicateComponentError(ComposerError): ...


class TelemetryProviderAlreadySetError(ComposerError): ...


class TelemetryConfigConflictError(ComposerError): ...


class ComponentNotFoundError(ComposerError): ...


class SeriesNotFoundError(ComposerError): ...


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
