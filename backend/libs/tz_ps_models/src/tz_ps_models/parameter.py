"""The Parameter value type: a per-timestep series attached to a component.

A Parameter carries a component's per-timestep values for one attribute, keyed
by (name, component_type, attribute, selectors_key). Selectors identify the
fixed coordinates distinguishing multiple values for the same component
attribute (e.g. fuel, mode); the PyPSA case has no selectors, so
``selectors_key`` is empty.

Today every varying value aligns to the network's timesteps; future
indexed-parameter work will represent varying dimensions explicitly as axes.
``TIME_SERIES`` is the one-dimensional dense indexed case over timesteps.

Framework-neutral: no pandas/pypsa import.
"""

from __future__ import annotations

import json
import math
from collections.abc import Mapping
from enum import StrEnum
from typing import TYPE_CHECKING, Any, NamedTuple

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

    Mirrors the MetadataValue types on ComponentModel. This is the *datatype*
    axis (what a value is), independent of the *representation* axis (ValueKind).
    """

    BOOL = "bool"
    INT = "int"
    FLOAT = "float"
    STRING = "string"


class ValueKind(StrEnum):
    """How a parameter's value is represented over time.

    The *representation* axis, independent of the scalar datatype (ValueType).
    Only ``TIME_SERIES`` is exercised so far; further kinds (a constant, or daily
    /weekly/monthly profiles) arrive with their features.
    """

    TIME_SERIES = "time_series"


class ParameterType(NamedModel):
    """A named parameter of a component type within a Framework.

    The first-class type behind a Parameter's ``attribute`` (its ``name`` is the
    attribute, e.g. ``p_max_pu``). ``value_type`` is the scalar data type;
    ``supports_series`` marks a static-or-series field that may also carry a
    per-timestep ``TIME_SERIES`` (so a field's series capability is derivable
    from its parameter types rather than a separate list).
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


class ParameterKey(NamedTuple):
    """A Parameter's identity, extending ComponentKey's ordering (name first).

    ``ParameterKey(*component_key, attribute)`` is the no-selectors case
    (``selectors_key == ""``), which is every PyPSA parameter.
    """

    name: str
    component_type: str
    attribute: str
    selectors_key: str = ""


def normalise_selectors(value: Any) -> tuple[tuple[str, str], ...]:
    """Normalise a selectors mapping (or pair sequence) to a sorted tuple.

    Keys are lower-cased and the pairs sorted, so ``{"fuel": "gas", "mode": "1"}``
    and ``{"mode": "1", "fuel": "gas"}`` share one identity. Two keys that
    collide under case-normalisation are rejected; silently dropping one would
    be data loss.
    """
    if value is None:
        return ()
    if isinstance(value, (str, bytes, bytearray)):
        raise ValueError("selectors must be a mapping or sequence of pairs, not a string")
    items = list(value.items()) if isinstance(value, Mapping) else [(k, v) for k, v in value]

    normalised: dict[str, str] = {}
    for raw_key, raw_value in items:
        key = str(raw_key).lower()
        if key in normalised:
            raise ValueError(
                f"selector key {raw_key!r} collides with another under case-normalisation"
            )
        normalised[key] = str(raw_value)
    return tuple(sorted(normalised.items()))


def selectors_key_of(selectors: tuple[tuple[str, str], ...]) -> str:
    """A canonical, order-independent key for a normalised selectors tuple.

    Empty for the no-selectors case; otherwise canonical JSON (sorted keys, no
    whitespace) so the key is collision-safe and stable on the wire.
    """
    if not selectors:
        return ""
    return json.dumps(dict(selectors), sort_keys=True, separators=(",", ":"))


class Parameter(BaseModel):
    """A frozen per-timestep series for one attribute of one component."""

    model_config = ConfigDict(frozen=True)

    component_type: str
    component_name: str
    attribute: str
    value_kind: ValueKind
    values: tuple[ExtendedFloat, ...]
    selectors: tuple[tuple[str, str], ...] = ()

    @field_validator("values", mode="before")
    @classmethod
    def _coerce_non_finite_values(cls, value: Any) -> Any:
        if value is None or isinstance(value, (str, bytes)):
            return value
        try:
            return [_finite_or_sentinel(item) for item in value]
        except TypeError:
            return value

    @field_validator("selectors", mode="before")
    @classmethod
    def _normalise_selectors(cls, value: Any) -> tuple[tuple[str, str], ...]:
        return normalise_selectors(value)

    @property
    def selectors_key(self) -> str:
        return selectors_key_of(self.selectors)

    @property
    def parameter_key(self) -> ParameterKey:
        return ParameterKey(
            self.component_name, self.component_type, self.attribute, self.selectors_key
        )

    @field_serializer("values")
    def _serialize_values(self, data: tuple[ExtendedFloat, ...]) -> list[ExtendedFloat]:
        return list(data)

    @field_serializer("selectors")
    def _serialize_selectors(self, data: tuple[tuple[str, str], ...]) -> dict[str, str]:
        return dict(data)
