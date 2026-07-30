"""All subclass ValueError, so callers catching that keep working."""

from __future__ import annotations


class ComposerError(ValueError): ...


class InvalidConfigError(ComposerError): ...


class InvalidComponentAttributesError(ComposerError): ...


class DuplicateComponentError(ComposerError): ...


class UnknownComponentError(ComposerError): ...


class ProjectMismatchError(ComposerError): ...
