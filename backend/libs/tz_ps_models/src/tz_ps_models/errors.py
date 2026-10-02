from __future__ import annotations

from typing import NamedTuple


class ModelsError(ValueError): ...


class UnknownComponentTypeError(ModelsError): ...


class UnknownFrameworkError(ModelsError): ...


class ValueCountError(ModelsError):
    """A series has a different number of values from the network's timesteps.

    ``NetworkModel.validate_values`` checks every series. A call that writes a value
    through the keyword form of an add or ``ComponentHandle.set`` checks the count
    itself once the timesteps are known. A constant needs no network to judge, so
    that case is checked at construction."""

    def __init__(self, message: str, failures: tuple[AttributeFailure, ...] = ()) -> None:
        super().__init__(message)
        self.failures = failures


class AttributeFailure(NamedTuple):
    """One attribute a framework refused, and why."""

    attribute: str
    """The dotted path within the attributes, carrying no transport prefix: this layer
    does not know that the attributes arrived in a request body."""

    message: str


class ValueShapeError(ModelsError):
    def __init__(self, message: str, failures: tuple[AttributeFailure, ...] = ()) -> None:
        super().__init__(message)
        self.failures = failures


class BreakpointOrderError(ValueShapeError):
    """A curve's breakpoints must strictly increase along the x axis. PyPSA sorts
    them on import, so a curve stored out of order is read back meaning something
    else.

    A ValueShapeError so that a refusal carrying ``failures`` is reported per
    attribute wherever the other shape refusals are.
    """


class AttributeCollisionError(ModelsError): ...


class ValueKindError(ModelsError): ...


class UnpinnedNetworkError(ModelsError): ...


class UnknownAttributeError(ModelsError): ...


class InvalidObjectKeyError(ModelsError): ...


class MalformedParameterError(ModelsError): ...
