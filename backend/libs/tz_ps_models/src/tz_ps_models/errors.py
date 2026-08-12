from __future__ import annotations


class ModelsError(ValueError): ...


class ValueCountError(ModelsError):
    """Raised by ``NetworkModel.validate_values`` rather than when a parameter is
    attached, because only the network knows the timestep count."""


class CoordinateCollisionError(ModelsError): ...


class NoSingleValueError(ModelsError):
    """Raised rather than answering ``None``, which a caller could not tell from
    holding nothing. Read the values with ``parameters_for``."""


class AttributeCollisionError(ModelsError): ...


class ValueKindError(ModelsError): ...
