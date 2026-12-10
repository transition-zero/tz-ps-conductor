"""The Parameter value type: one attribute's values, attached to a component.

A Parameter carries one attribute's values for one component; within its
component it is identified by that attribute alone.

``ValueKind`` says whether those values vary: a series aligns to the network's
timesteps, a constant is a single value. A repeating daily or weekly profile
would be a third kind and is not built.

Framework-neutral: no pandas/pypsa import.
"""

from __future__ import annotations

from collections.abc import Callable, Mapping, Sequence
from enum import StrEnum
from typing import TYPE_CHECKING, Any, TypeVar

import numpy as np
from pydantic import (
    BaseModel,
    ConfigDict,
    Field,
    model_serializer,
    model_validator,
)

from tz_ps_models.errors import (
    BreakpointOrderError,
    GroupOrderError,
    MalformedParameterError,
    ValueCountError,
)
from tz_ps_models.expressions import AttributeKind
from tz_ps_models.float_array import (
    FloatArray,
    FloatArrayLike,
    build_empty_float_array,
    is_same_value,
    set_arrays_read_only,
)
from tz_ps_models.solve_options import SolveOptionChoice
from tz_ps_models.types import NamedModel, StorableText
from tz_ps_models.values import MetadataValue

if TYPE_CHECKING:
    from tz_ps_models.framework import Framework


class ValueKind(StrEnum):
    """What a parameter's values are indexed by.

    A constant carries one value rather than a series of identical ones, which
    is what stops a yes/no flag or an unchanging operating life becoming a
    27-long run of the same number.

    A curve is indexed by breakpoint rather than by timestep, and each of its
    values is paired with an x coordinate in ``x_values``. The x axis is a
    quantity the solver chooses, such as a generator's output, so a curve is a
    rule for working out a value rather than a value.
    """

    SERIES = "series"
    CONSTANT = "constant"
    CURVE = "curve"


class SeriesSupport(StrEnum):
    """Whether a framework lets a parameter carry a per-timestep series.

    Three-valued rather than a bool: ``OPTIONAL`` is a framework declaring an
    attribute as either static or series, and it has no opinion to contradict.
    Reading that as ``REQUIRED`` refuses a static value the framework permits.
    """

    NONE = "none"
    OPTIONAL = "optional"
    REQUIRED = "required"


class ValueType(StrEnum):
    """The scalar data type of a parameter's value.

    Mirrors the MetadataValue types on ComponentModel: the datatype of a value,
    what it is (a bool, int, float or string).
    """

    BOOL = "bool"
    INT = "int"
    FLOAT = "float"
    STRING = "string"


class ParameterGroup(StrEnum):
    """The section a client lists an attribute under, declared in column order.
    Shared by every framework, as ``TypeGlyph`` is."""

    BASICS = "basics"
    ELECTRICAL = "electrical"
    CAPACITY = "capacity"
    COSTS = "costs"
    OPERATION = "operation"
    STORAGE = "storage"
    UNIT_COMMITMENT = "unit_commitment"
    MAINTENANCE = "maintenance"
    EMISSIONS = "emissions"
    CONSTRAINT = "constraint"
    MODEL_SETTINGS = "model_settings"
    TIME = "time"
    SPORES = "spores"
    RESULTS = "results"


_Row = TypeVar("_Row")


def build_group_order(
    rows: Sequence[_Row],
    *,
    name: Callable[[_Row], str],
    is_input: Callable[[_Row], bool],
    group: Callable[[_Row], ParameterGroup | None],
    paired_input: Callable[[_Row], str | None],
    rank: Callable[[_Row], int] | None = None,
) -> list[_Row]:
    """The rows in the order a client lists them.

    Groups follow the ``ParameterGroup`` order. Within a group the inputs keep their given
    order, or follow ``rank`` where it is given, each paired output sits straight after its
    input, and an output with no paired input comes last. Raises GroupOrderError on a row with no
    group or a pairing to an absent input.
    """
    for row in rows:
        if group(row) is None:
            raise GroupOrderError(f"{name(row)!r} has no attribute group")
    ranked = rows if rank is None else sorted(rows, key=rank)
    outputs_by_input: dict[str, list[_Row]] = {}
    for row in ranked:
        if (input_name := paired_input(row)) is not None:
            outputs_by_input.setdefault(input_name, []).append(row)
    placed: list[_Row] = []
    for row in ranked:
        if paired_input(row) is None:
            placed.append(row)
            placed.extend(outputs_by_input.get(name(row), ()))
    if len(placed) != len(rows):
        raise GroupOrderError("a paired output names an input that is not among the rows")
    group_rank = {member: i for i, member in enumerate(ParameterGroup)}
    return sorted(
        placed,
        key=lambda r: (group_rank[group(r)], not is_input(r) and paired_input(r) is None),  # type: ignore[index]
    )


class CurveSupport(BaseModel):
    """What a piecewise curve on a field varies against.

    ``x`` is the quantity a breakpoint measures, which is not always the capacity
    in ``scaled_by``: a Store's marginal cost varies against ``p_pu`` and is scaled
    by ``e_nom``. ``scaled_by`` is None where ``x`` is not per unit.
    """

    model_config = ConfigDict(frozen=True, extra="forbid")

    x: str
    scaled_by: str | None = None
    one_sign: bool = Field(default=False, description="Whether the curve may not cross zero")


class ReferenceKind(StrEnum):
    COMPONENT = "component"
    ATTRIBUTE = "attribute"


class ReferenceStrength(StrEnum):
    """What the framework does with a reference whose target is absent.

    ``REQUIRED``: a solve fails, so a save refuses it. ``ADVISORY``: the framework only
    warns, so a save keeps it and reports it. Neither applies to an empty value, which
    names nothing.
    """

    REQUIRED = "required"
    ADVISORY = "advisory"


class FieldReference(BaseModel):
    """What a string field's value names. A save checks it by ``strength``.

    A ``COMPONENT`` reference names a component of one of ``component_types``, or,
    where ``type_from_field`` is set, of the type that other field of the same
    component holds. An ``ATTRIBUTE`` reference names an attribute of
    ``component_type``. ``also_catalogue``: the value may instead name an entry of
    the framework's shipped catalogue of standard types. An empty value names
    nothing, for every reference: whether the field may be empty is the
    ``ParameterType``'s ``required``.
    """

    model_config = ConfigDict(frozen=True, extra="forbid")

    kind: ReferenceKind
    component_types: tuple[str, ...] = ()
    type_from_field: str | None = None
    component_type: str | None = None
    strength: ReferenceStrength | None = None
    also_catalogue: bool = False


class ParameterType(NamedModel):
    """A named parameter of a component type within a Framework.

    The first-class type behind a Parameter's ``attribute`` (its ``name`` is the
    attribute, e.g. ``p_max_pu``). ``value_type`` is the scalar data type;
    ``series_support`` says whether a per-timestep series is refused, permitted or
    required, so a field's series capability is derivable from its parameter types
    rather than from a separate list.
    """

    framework_name: str = Field(description="Name of the defining framework")

    @property
    def framework(self) -> Framework:
        """The Framework that the component is defined in"""
        from tz_ps_models.framework import Framework

        return Framework.get(self.framework_name)

    value_type: ValueType = Field(description="Valid value type of the parameter type")

    series_support: SeriesSupport = Field(
        default=SeriesSupport.NONE,
        description="Whether a per-timestep series is refused, permitted or required",
    )

    display_name: str = Field(description="Friendly display name of the parameter type")

    description: str = Field(default_factory=str, description="Description of the parameter type")

    is_output_field: bool = Field(description="Is the field the result of solving the model")

    kind: AttributeKind = Field(description="How an expression reads the field")

    unit: str | None = Field(default=None, description="The unit, or None where none is stated")

    default: MetadataValue | None = Field(
        default=None,
        description=(
            "The value the framework uses when a component sets none, non-finite as the "
            "ExtendedFloat strings. Nothing resolves or stores it as a component's value."
        ),
    )

    required: bool | None = Field(
        default=None,
        description="Whether a write must set it, or None where the framework does not say",
    )

    curve: CurveSupport | None = Field(
        default=None, description="The curve the field can hold, or None where it holds none"
    )

    references: FieldReference | None = Field(
        default=None, description="What the field's value names, or None where it names nothing"
    )

    default_rank: int | None = Field(
        default=None,
        ge=1,
        description=(
            "Where a client shows the field by default, counting from 1 among the type's "
            "inputs or among its outputs, or None where it is shown only on request"
        ),
    )

    group: ParameterGroup | None = Field(
        default=None, description="The group a client lists the field under, or None where unset"
    )

    paired_input: str | None = Field(
        default=None,
        description=(
            "For an output, the input of the same component type it sits after and shares a "
            "group with, or None. A result paired with a variable must hold its solved value"
        ),
    )

    allowed_values: tuple[SolveOptionChoice, ...] | None = Field(
        default=None,
        description="The only values a string field may hold, or None where it may hold any",
    )

    @model_validator(mode="after")
    def _validate_allowed_values_are_strings(self) -> ParameterType:
        if self.allowed_values is not None and self.value_type is not ValueType.STRING:
            raise ValueError(
                f"{self.name!r} is a {self.value_type.value} field; only a string field "
                "takes allowed values"
            )
        return self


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

    attribute: StorableText
    value_kind: ValueKind = ValueKind.SERIES
    x_values: FloatArray = Field(default_factory=build_empty_float_array)
    """The x coordinate each value sits at. Empty for every kind but a curve."""
    values: FloatArray

    __hash__ = None  # type: ignore[assignment]

    if TYPE_CHECKING:
        # Pydantic would type each array field as the array it holds, not as what a caller writes.
        def __init__(
            self,
            *,
            attribute: str,
            value_kind: ValueKind = ...,
            x_values: FloatArrayLike = ...,
            values: FloatArrayLike,
        ) -> None: ...

    def __eq__(self, other: object) -> bool:
        if not isinstance(other, Parameter):
            return NotImplemented
        return (
            self.attribute == other.attribute
            and self.value_kind is other.value_kind
            and is_same_value(self.x_values, other.x_values)
            and is_same_value(self.values, other.values)
        )

    def __deepcopy__(self, memo: dict[int, Any] | None = None) -> Any:
        copied = super().__deepcopy__(memo)
        set_arrays_read_only(copied.__dict__)
        return copied

    def __setstate__(self, state: dict[Any, Any]) -> None:
        super().__setstate__(state)
        set_arrays_read_only(self.__dict__)

    @model_validator(mode="after")
    def _only_a_curve_carries_x_values(self) -> Parameter:
        if self.x_values.size and self.value_kind is not ValueKind.CURVE:
            raise MalformedParameterError(
                f"{self.attribute!r} is a {self.value_kind.value} carrying x values; "
                f"only a curve pairs its values with an x coordinate."
            )
        return self

    @model_validator(mode="after")
    def _a_curve_is_readable_as_a_curve(self) -> Parameter:
        """The three things a curve needs that no network is required to judge.

        PyPSA sorts a curve's rows on import and refuses a ragged one, so a
        curve stored out of order or with a missing coordinate saves here and
        then means something else there.
        """
        if self.value_kind is not ValueKind.CURVE:
            return self
        if len(self.x_values) != len(self.values):
            raise ValueCountError(
                f"{self.attribute!r} is a curve of {len(self.x_values)} x values and "
                f"{len(self.values)} values; a curve pairs one of each per breakpoint."
            )
        if len(self.values) < 2:
            raise ValueCountError(
                f"{self.attribute!r} is a curve of {len(self.values)} breakpoints; "
                f"a curve needs at least two breakpoints to describe a line."
            )
        if not (np.isfinite(self.x_values).all() and np.isfinite(self.values).all()):
            raise BreakpointOrderError(
                f"{self.attribute!r} is a curve holding a non-finite number: "
                f"x={self.x_values.tolist()}, y={self.values.tolist()}. A curve is "
                f"published as an object of number to number, and neither half "
                f"has a sentinel spelling."
            )
        if not (np.diff(self.x_values) > 0).all():
            raise BreakpointOrderError(
                f"{self.attribute!r} is a curve whose x values are not strictly "
                f"increasing: {self.x_values.tolist()}."
            )
        return self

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

    @model_serializer(mode="wrap")
    def _serialize_model(self, handler: Any) -> dict[str, Any]:
        """Omit the value kind from the wire when it carries the field's default."""
        data: dict[str, Any] = handler(self)
        # Read from the field rather than restating SERIES: changing the default
        # would otherwise make this omit a non-default value, and a series would
        # load back as whatever the new default is.
        if self.value_kind is type(self).model_fields["value_kind"].default:
            data.pop("value_kind", None)
        # Only a curve has x values, so every other parameter would otherwise
        # gain an empty list and every stored network would change for nothing.
        if not self.x_values.size:
            data.pop("x_values", None)
        return data
