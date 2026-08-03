"""The Parameter value type: a per-timestep series attached to a component.

A Parameter carries a component's per-timestep values for one attribute; within
its component it is identified by that attribute alone.

Every varying value aligns to the network's timesteps; a per-timestep series is
the only representation supported today. Other representations (a constant, or a
repeating daily/weekly/monthly profile) are future work and would arrive with an
explicit representation axis when the first one is built.

Framework-neutral: no pandas/pypsa import.
"""

from __future__ import annotations

import math
from enum import StrEnum
from typing import TYPE_CHECKING, Any

from pydantic import BaseModel, ConfigDict, Field, field_serializer, field_validator

from tz_ps_models.types import ExtendedFloat, NamedModel

if TYPE_CHECKING:
    from tz_ps_models.framework import Framework


def _finite_or_sentinel(value: Any) -> Any:
    """Map a non-finite real number to its ExtendedFloat sentinel string.

    Recognises any value ``float()`` accepts (a Python ``float``, a NumPy scalar,
    or a coercible string like ``"inf"``/``"nan"``), because non-finite values
    left as ``float`` ``NaN``/``inf`` break round-trip equality and serialise to
    ``null``. Finite values and non-numeric inputs are returned unchanged (so a
    finite scalar keeps its original type and a bad value still fails validation).
    """
    try:
        number = float(value)
    except (TypeError, ValueError):
        return value
    if math.isnan(number):
        return "NaN"
    if number == math.inf:
        return "Infinity"
    if number == -math.inf:
        return "-Infinity"
    return value


class ValueType(StrEnum):
    """The scalar data type of a parameter's value.

    Mirrors the MetadataValue types on ComponentModel: the datatype of a value,
    what it is (a bool, int, float or string).
    """

    BOOL = "bool"
    INT = "int"
    FLOAT = "float"
    STRING = "string"


class ParameterType(NamedModel):
    """A named parameter of a component type within a Framework.

    The first-class type behind a Parameter's ``attribute`` (its ``name`` is the
    attribute, e.g. ``p_max_pu``). ``value_type`` is the scalar data type;
    ``supports_series`` marks a static-or-series field that may also carry a
    per-timestep series (so a field's series capability is derivable from its
    parameter types rather than a separate list).
    """

    framework_name: str = Field(description="Name of the defining framework")

    @property
    def framework(self) -> Framework:
        """The Framework that the component is defined in"""
        from tz_ps_models.framework import Framework

        return Framework.get(self.framework_name)

    value_type: ValueType = Field(description="Valid value type of the parameter type")

    supports_series: bool = Field(
        default=False,
        description="Whether this parameter may also carry a per-timestep series",
    )

    display_name: str = Field(description="Friendly display name of the parameter type")

    description: str = Field(default_factory=str, description="Description of the parameter type")

    is_output_field: bool = Field(description="Is the field the result of solving the model")


class Parameter(BaseModel):
    """A frozen per-timestep series for one attribute of one component.

    Carries no component identity: a parameter is projected from, and attached to,
    the component that owns it (see ``ComponentModel.parameters``). The network
    re-attaches the owning component's identity at the serialisation boundary, so
    each wire entry still says which component it belongs to.
    """

    model_config = ConfigDict(frozen=True)

    attribute: str
    values: tuple[ExtendedFloat, ...]

    @field_validator("values", mode="before")
    @classmethod
    def _coerce_non_finite_values(cls, value: Any) -> Any:
        if value is None or isinstance(value, (str, bytes)):
            return value
        try:
            return [_finite_or_sentinel(item) for item in value]
        except TypeError:
            return value

    @field_serializer("values")
    def _serialize_values(self, data: tuple[ExtendedFloat, ...]) -> list[ExtendedFloat]:
        return list(data)
