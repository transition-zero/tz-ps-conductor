"""All subclass ValueError, so callers catching that keep working."""

from __future__ import annotations

from typing import NamedTuple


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


class ComponentNotFoundError(ComposerError): ...


class ProjectMismatchError(ComposerError): ...


class NetworkNotSolvedError(ComposerError):
    """No version of this network holds the results that were asked for."""

    def __init__(self, project: str, name: str, status: str, *, remedy: str = "") -> None:
        said = f"network {name!r} in project {project!r} has no results to report (status {status})"
        super().__init__(f"{said}. {remedy}" if remedy else said)
