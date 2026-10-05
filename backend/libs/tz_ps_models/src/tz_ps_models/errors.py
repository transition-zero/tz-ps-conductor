from __future__ import annotations

from typing import TYPE_CHECKING

if TYPE_CHECKING:
    from tz_ps_models.references import UnresolvedReference


class ModelsError(ValueError): ...


class UnknownComponentTypeError(ModelsError): ...


class AttachedComponentRenameError(ModelsError): ...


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


class InvalidNetworkValuesError(ModelsError):
    def __init__(self, unresolved: tuple[UnresolvedReference, ...]) -> None:
        super().__init__(
            "required references name nothing: "
            + ", ".join(f"{each.location} {each.message}" for each in unresolved)
        )
        self.unresolved = unresolved
