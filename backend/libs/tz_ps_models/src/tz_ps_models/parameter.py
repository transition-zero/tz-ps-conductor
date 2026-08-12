"""The Parameter value type: a per-timestep series attached to a component.

A Parameter carries one attribute's values for one component; within its
component it is identified by that attribute and its coordinates.

``ValueKind`` says whether those values vary: a series aligns to the network's
timesteps, a constant is a single value. A repeating daily or weekly profile
would be a third kind and is not built.

Framework-neutral: no pandas/pypsa import.
"""

from __future__ import annotations

import json
import math
from collections import Counter
from collections.abc import Iterable, Mapping
from enum import StrEnum
from typing import TYPE_CHECKING, Any, TypeAlias

from pydantic import (
    BaseModel,
    ConfigDict,
    Field,
    field_serializer,
    field_validator,
    model_serializer,
    model_validator,
)

from tz_ps_models.errors import CoordinateCollisionError, ValueCountError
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


Coordinates: TypeAlias = tuple[tuple[str, str], ...]
CoordinatesInput: TypeAlias = "Mapping[str, str] | Iterable[tuple[str, str]] | None"


def normalise_coordinates(value: CoordinatesInput) -> Coordinates:
    """Coordinates in canonical form: names lower-cased, pairs sorted by name.

    Values keep the case they were written in. A region code or a fuel name is
    meaningful as written - ``NG`` and ``ng`` may be different fuels - whereas a
    coordinate name is not, so ``REGION`` and ``region`` are the same coordinate.
    """
    if value is None:
        return ()
    pairs = value.items() if isinstance(value, Mapping) else value
    normalised = []
    for name, member in pairs:
        if member is None:
            # str(None) would turn a missing value into the real coordinate
            # "None", which a row genuinely naming "None" would then collide with.
            raise CoordinateCollisionError(f"coordinate {str(name).lower()!r} has no value")
        normalised.append((str(name).lower(), str(member)))
    collisions = sorted(
        name for name, count in Counter(name for name, _ in normalised).items() if count > 1
    )
    if collisions:
        raise CoordinateCollisionError(
            f"coordinate name(s) {', '.join(collisions)} given more than once, "
            f"differing only by case"
        )
    return tuple(sorted(normalised))


def coordinates_key(coordinates: Coordinates) -> str:
    """A canonical string for a coordinate set, usable as a lookup key.

    Compact JSON with sorted keys, so two coordinate sets written in a different
    order produce the same key and can be compared or stored as one.
    """
    return json.dumps(dict(coordinates), sort_keys=True, separators=(",", ":"))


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

    default: ExtendedFloat | None = Field(
        default=None,
        description="Value in force when a component states none. Never stored on a component.",
    )
    """The framework's default for this attribute.

    Sparse sources state only the values that differ from it, so a component
    holding nothing is not missing data - it is using the default. Resolution
    happens on read (``NetworkModel.effective_value``); nothing is written, which
    is what keeps a 23-technology, 27-year model at hundreds of stored rows
    rather than tens of thousands."""


class Parameter(BaseModel):
    """One attribute's values for one component, frozen.

    Carries no component identity: a parameter is projected from, and attached to,
    the component that owns it (see ``ComponentModel.parameters``). The network
    re-attaches the owning component's identity at the serialisation boundary, so
    each wire entry still says which component it belongs to.
    """

    model_config = ConfigDict(frozen=True)

    attribute: str
    coordinates: Coordinates = ()
    value_kind: ValueKind = ValueKind.SERIES
    values: tuple[ExtendedFloat, ...]

    @field_validator("coordinates", mode="before")
    @classmethod
    def _normalise_coordinates(cls, value: Any) -> Any:
        return normalise_coordinates(value)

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
        """A copy whose coordinates are normalised.

        ``model_copy(update=...)`` is how this project updates a frozen model, and
        it bypasses field validation - so without this a caller can produce a
        parameter whose coordinates disagree with the key it is stored under.
        """
        if update is not None and "coordinates" in update:
            update = {**update, "coordinates": normalise_coordinates(update["coordinates"])}
        return super().model_copy(update=update, deep=deep)

    @property
    def coordinates_key(self) -> str:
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
    def _serialize_model(self, handler: Any) -> dict[str, Any]:
        """Omit coordinates and value kind from the wire when they are the default.

        A framework that uses neither - PyPSA - serialises exactly as it did
        so a framework using neither serialises unchanged.
        """
        data: dict[str, Any] = handler(self)
        if not self.coordinates:
            data.pop("coordinates", None)
        if self.value_kind is ValueKind.SERIES:
            data.pop("value_kind", None)
        return data
