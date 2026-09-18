from __future__ import annotations


class ModelsError(ValueError): ...


class UnknownComponentTypeError(ModelsError): ...


class UnknownFrameworkError(ModelsError): ...


class ValueCountError(ModelsError):
    """A series length is checked by ``NetworkModel.validate_values``, not when the
    parameter is attached, because only the network knows the timestep count. A
    constant needs no network to judge, so that case is checked at construction."""


class AttributeCollisionError(ModelsError): ...


class ValueKindError(ModelsError): ...


class BreakpointOrderError(ModelsError):
    """A curve's breakpoints must strictly increase along the x axis. PyPSA sorts
    them on import, so a curve stored out of order is read back meaning something
    else."""


class UnpinnedNetworkError(ModelsError): ...


class UnknownAttributeError(ModelsError): ...


class InvalidObjectKeyError(ModelsError): ...


class MalformedParameterError(ModelsError): ...
