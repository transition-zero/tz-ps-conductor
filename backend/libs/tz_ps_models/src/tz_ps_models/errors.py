"""All subclass ValueError, so callers catching that keep working."""

from __future__ import annotations


class ModelsError(ValueError): ...


class ComponentTypeMismatchError(ModelsError): ...


class UnresolvedComponentTypeError(ModelsError): ...
