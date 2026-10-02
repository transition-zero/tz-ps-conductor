from __future__ import annotations

from collections.abc import Iterable
from typing import TYPE_CHECKING, NamedTuple

if TYPE_CHECKING:
    from tz_ps_models.component import ComponentKey


class ModelsError(ValueError): ...


class UnknownComponentTypeError(ModelsError): ...


class UnknownFrameworkError(ModelsError): ...


class ValueCountError(ModelsError):
    """A value holds the wrong number of entries.

    The keyword form of an add and ``ComponentHandle.set`` raise it for a wrong count
    once the timesteps are known. ``NetworkModel.validate_values`` reports a wrong
    count as an ``Inconsistency`` instead. A constant needs no network to judge, so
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


class Inconsistency(NamedTuple):
    component: ComponentKey
    attribute: str
    message: str

    @property
    def identifier(self) -> str:
        return f"{self.component.component_type}.{self.component.name}.{self.attribute}"


class InvalidNetworkValuesError(ModelsError):
    def __init__(self, inconsistencies: Iterable[Inconsistency]) -> None:
        self.inconsistencies = tuple(inconsistencies)
        count = len(self.inconsistencies)
        self.summary = f"the network holds {count} problem{'' if count == 1 else 's'}"
        messages = "; ".join(inconsistency.message for inconsistency in self.inconsistencies)
        super().__init__(f"{self.summary}: {messages}")


class AttributeCollisionError(ModelsError): ...


class ValueKindError(ModelsError): ...


class UnpinnedNetworkError(ModelsError): ...


class UnknownAttributeError(ModelsError): ...


class InvalidObjectKeyError(ModelsError): ...


class MalformedParameterError(ModelsError): ...
