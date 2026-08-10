"""The Parameter value type: a per-timestep series attached to a component.

A Parameter carries a component's per-timestep values for one attribute; within
its component it is identified by that attribute plus the ``coordinates`` that
pin it, so several parameters can share one attribute without colliding.

Every varying value aligns to the network's timesteps; a per-timestep series is
the only representation supported today. Other representations (a constant, or a
repeating daily/weekly/monthly profile) are future work and would arrive with an
explicit representation axis when the first one is built.

Framework-neutral: no pandas/pypsa import.
"""

from __future__ import annotations

import json
import math
from collections.abc import Mapping
from enum import StrEnum
from typing import TYPE_CHECKING, Any, TypeAlias

from pydantic import (
    BaseModel,
    ConfigDict,
    Field,
    SerializerFunctionWrapHandler,
    field_serializer,
    field_validator,
    model_serializer,
)

from tz_ps_models.errors import CoordinateCollisionError
from tz_ps_models.types import ExtendedFloat, NamedModel

if TYPE_CHECKING:
    from tz_ps_models.framework import Framework

Coordinates: TypeAlias = tuple[tuple[str, str], ...]
"""A parameter's pinning index members, as ordered (name, member) pairs.

For the OSeMOSYS Atlantis model, technology CSP's capacity factor for the
in-season day time slice is ``(("region", "Atlantis_00A"), ("timeslice", "ID"))``.
A PyPSA parameter needs none, so it is ``()``."""

CoordinatesInput: TypeAlias = "Mapping[str, str] | Coordinates"
"""What a caller may pass as coordinates: a mapping, or already-ordered pairs."""


def normalise_coordinates(value: Any) -> Coordinates:
    """Coordinates in canonical form: names lower-cased, pairs sorted.

    Normalising here rather than when the key is computed is what makes identity
    independent of the order and casing a caller happened to write. Two names
    that match once lower-cased are rejected, because keeping only one of them
    would silently drop a coordinate (see ``CoordinateCollisionError``).

    OSeMOSYS set names are upper-case in the source datafile, so Atlantis's
    ``{"TIMESLICE": "ID", "REGION": "Atlantis_00A"}`` normalises to
    ``(("region", "Atlantis_00A"), ("timeslice", "ID"))``. Only the names are
    lower-cased; the members are stored exactly as given, because ``"ID"``
    (in-season day) and ``"id"`` would be different time slices.
    """
    if not value:
        return ()
    pairs = tuple(value.items() if isinstance(value, Mapping) else value)
    normalised = {str(name).lower(): member for name, member in pairs}
    if len(normalised) != len(pairs):
        raise CoordinateCollisionError(
            "coordinate names collide once lower-cased; rename one rather than "
            f"losing it: {sorted(str(name) for name, _ in pairs)}"
        )
    return tuple(sorted(normalised.items()))


def coordinates_key(value: CoordinatesInput) -> str:
    """Coordinates as one canonical string; ``""`` when there are none.

    Extends parameter identity from ``attribute`` to
    ``(attribute, coordinates_key)``. Atlantis's CSP capacity factor for the
    in-season day time slice keys to
    ``'{"region":"Atlantis_00A","timeslice":"ID"}'``; its five siblings differ
    only in the time slice, which is what keeps all six on one attribute.

    JSON rather than a ``k=v|k=v`` join, because the join is ambiguous:
    ``{"a": "x|b=y"}`` and ``{"a": "x", "b": "y"}`` would both flatten to
    ``a=x|b=y`` and collide.
    """
    normalised = normalise_coordinates(value)
    if not normalised:
        return ""
    return json.dumps(dict(normalised), sort_keys=True, separators=(",", ":"))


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
    """How many values a parameter holds.

    ``SERIES`` is one value per network timestep; ``CONSTANT`` is a single value
    that does not vary over time - an OSeMOSYS ``CapacityToActivityUnit``, say.

    Distinct from ``ValueType`` below, which says whether a value is a bool, an
    int, a float or a string: a constant can be any of those. Kind is how many,
    type is what.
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
    coordinates: Coordinates = ()
    """The index members that pin this parameter down, beyond its attribute.

    A PyPSA parameter needs none: a generator's ``p_max_pu`` is fully identified
    by its component and attribute. In OSeMOSYS Atlantis, technology CSP's
    ``capacityfactor`` needs the time slice it applies to
    (``(("region", "Atlantis_00A"), ("timeslice", "ID"))``), and
    ``inputactivityratio`` needs the fuel and mode of operation as well
    (``(("fuel", "DS"), ("region", "Atlantis_00A"), ...)``).

    Stored as a tuple of pairs rather than a mapping so a frozen Parameter stays
    hashable.
    """

    value_kind: ValueKind = ValueKind.SERIES
    """How many values this parameter holds - one per timestep, or just one.

    Defaults to a series, so a parameter that says nothing behaves exactly as it
    did before kinds existed."""

    @field_validator("coordinates", mode="before")
    @classmethod
    def _normalise_coordinates(cls, value: Any) -> Any:
        return normalise_coordinates(value)

    @property
    def coordinates_key(self) -> str:
        """This parameter's coordinates as one canonical string; ``""`` if none."""
        return coordinates_key(self.coordinates)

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
    def _serialize_model(self, handler: SerializerFunctionWrapHandler) -> dict[str, Any]:
        # Omit empty coordinates entirely, so a parameter that carries none
        # serializes exactly as it did before coordinates existed and a stored
        # network's wire shape is unchanged. The rule lives here rather than as
        # an exclude_* flag at each call site, so it still holds as this type
        # gains fields. Coordinates go out as an object, not a list of pairs,
        # because that is what reads well and what a warehouse column holds.
        data: dict[str, Any] = handler(self)
        coordinates = data.pop("coordinates", ())
        if coordinates:
            data["coordinates"] = dict(coordinates)
        # Same rule for the kind: a series is the default, so omitting it keeps
        # a stored network's bytes unchanged.
        if data.pop("value_kind", ValueKind.SERIES) != ValueKind.SERIES:
            data["value_kind"] = self.value_kind.value
        return data
