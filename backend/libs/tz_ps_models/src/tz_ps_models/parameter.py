"""The Parameter value type: one attribute's values, attached to a component.

A Parameter carries one attribute's values for one component; within its
component it is identified by that attribute alone.

``ValueKind`` says whether those values vary: a series aligns to the network's
timesteps, a constant is a single value. A repeating daily or weekly profile
would be a third kind and is not built.

Framework-neutral: no pandas/pypsa import.
"""

from __future__ import annotations

import math
from collections.abc import Mapping
from enum import StrEnum
from typing import TYPE_CHECKING, Any

from pydantic import (
    BaseModel,
    ConfigDict,
    Field,
    field_serializer,
    field_validator,
    model_serializer,
    model_validator,
)

from tz_ps_models.errors import ValueCountError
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


class ValueKind(StrEnum):
    """Whether a parameter's values vary over the network's timesteps.

    A constant carries one value rather than a series of identical ones, which
    is what stops a yes/no flag or an unchanging operating life becoming a
    27-long run of the same number.
    """

    SERIES = "series"
    CONSTANT = "constant"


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
    ``supports_series`` marks a field that may carry a per-timestep series (so a
    field's series capability is derivable from its parameter types rather than a
    separate list). ``requires_series`` narrows that to a field that may carry
    nothing else.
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

    requires_series: bool = Field(
        default=False,
        description="Whether this parameter may carry nothing but a per-timestep series",
    )
    """Whether a series is the only kind this parameter may hold.

    Distinct from ``supports_series``, which says a series is *permitted*. A
    framework declaring an attribute as either static or series has no opinion to
    contradict, and a single bool cannot say that: it reads as "must be a series"
    and refuses a static value the framework allows.
    """

    display_name: str = Field(description="Friendly display name of the parameter type")

    description: str = Field(default_factory=str, description="Description of the parameter type")

    is_output_field: bool = Field(description="Is the field the result of solving the model")

    default: ExtendedFloat | None = Field(
        default=None,
        description="A default the framework declares for this attribute. Nothing applies it.",
    )
    """A default the framework declares for this attribute.

    Nothing in the composer reads it: a component holding nothing for an
    attribute reads as ``None``, not as the default. It is ``None`` on every
    PyPSA parameter type, because the registry generator does not carry PyPSA's
    own defaults through into it - those stay in the vendored registry file. The
    field is kept so a framework can declare one."""


class Parameter(BaseModel):
    """One attribute's values for one component, frozen.

    Carries no component identity: a parameter is projected from, and attached to,
    the component that owns it (see ``ComponentModel.parameters``). The network
    re-attaches the owning component's identity at the serialisation boundary, so
    each wire entry still says which component it belongs to.
    """

    # extra="forbid" so a stored payload carrying a field this model no longer
    # declares is refused rather than loaded with the field quietly dropped and
    # written back without it.
    model_config = ConfigDict(frozen=True, extra="forbid")

    attribute: str
    value_kind: ValueKind = ValueKind.SERIES
    values: tuple[ExtendedFloat, ...]

    @model_validator(mode="after")
    def _a_constant_holds_exactly_one_value(self) -> Parameter:
        # Unlike a series length, this needs no network to judge, so deferring it
        # to validate_values would let a bad constant be stored and serialised
        # first.
        if self.value_kind is ValueKind.CONSTANT and len(self.values) != 1:
            raise ValueCountError(
                f"{self.attribute!r} is a constant holding {len(self.values)} values; "
                f"a constant holds exactly one."
            )
        return self

    def model_copy(self, *, update: Mapping[str, Any] | None = None, deep: bool = False) -> Any:
        """Pydantic applies no validator to ``update``, so the whole model is
        revalidated - every invariant this class states is reachable here."""
        if update is None:
            return super().model_copy(deep=deep)
        return type(self).model_validate({**dict(self), **dict(update)})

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

    @model_serializer(mode="wrap")
    def _serialize_model(self, handler: Any) -> dict[str, Any]:
        """Omit the value kind from the wire when it carries the field's default."""
        data: dict[str, Any] = handler(self)
        # Read from the field rather than restating SERIES: changing the default
        # would otherwise make this omit a non-default value, and a series would
        # load back as whatever the new default is.
        if self.value_kind is type(self).model_fields["value_kind"].default:
            data.pop("value_kind", None)
        return data
