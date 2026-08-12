from __future__ import annotations


class ModelsError(ValueError): ...


class UnknownComponentTypeError(ModelsError): ...


class UnknownFrameworkError(ModelsError, KeyError):
    """Also a KeyError because that is what the framework registry raised before it was
    typed, and callers catch it."""
