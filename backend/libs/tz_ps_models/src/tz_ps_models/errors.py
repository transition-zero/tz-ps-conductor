from __future__ import annotations


class ModelsError(ValueError): ...


class UnknownComponentTypeError(ModelsError): ...


class UnknownFrameworkError(ModelsError): ...


class ValueCountError(ModelsError):
    """A series length is checked by ``NetworkModel.validate_values``, not when the
    parameter is attached, because only the network knows the timestep count. A
    constant needs no network to judge, so that case is checked at construction."""


class CoordinateCollisionError(ModelsError): ...


class NoSingleValueError(ModelsError):
    """Raised rather than answering ``None``, which a caller could not tell from
    holding nothing. Read the values with ``parameters_for``."""


class AttributeCollisionError(ModelsError): ...


class ValueKindError(ModelsError): ...


class UnpinnedNetworkError(ModelsError): ...


class UnknownAttributeError(ModelsError): ...
