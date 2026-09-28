from __future__ import annotations

import re
from collections.abc import Mapping
from enum import StrEnum
from typing import TYPE_CHECKING, Any, ClassVar, NamedTuple, TypeVar, cast

from pydantic import (
    ConfigDict,
    Field,
    PrivateAttr,
    ValidationError,
    ValidationInfo,
    field_serializer,
    model_validator,
)

from tz_ps_models.errors import AttributeCollisionError, BreakpointOrderError
from tz_ps_models.parameter import (
    Parameter,
    ParameterType,
    SeriesSupport,
    ValueKind,
)
from tz_ps_models.types import ExtendedFloat, NamedModel
from tz_ps_models.values import (
    MetadataValue,
    is_breakpoint,
    is_curve_value,
    is_metadata_value,
    is_series_value,
    normalise_curve,
    normalise_series,
)

if TYPE_CHECKING:
    from tz_ps_models.framework import Framework

# Declared fields that are not component attributes: two identify the component,
# and `unmapped` holds a mapping rather than one attribute's value.
_NOT_ATTRIBUTES = ("name", "component_type", "unmapped")


def _validate_written_breakpoints(attribute: str, curve: Mapping[Any, Any]) -> None:
    """Read a written curve's keys as written, before pydantic coerces them.

    A declared curve field is typed ``Mapping[float, float]``, and pydantic gets
    to it first: it collapses two keys naming one breakpoint, and its own
    string-to-float coercion is looser than the grammar the contract publishes.
    Both are invisible downstream once that has happened.
    """
    unreadable = [key for key in curve if not is_breakpoint(key)]
    if unreadable:
        raise ValueError(
            f"{attribute!r} is a curve whose x coordinates are not all numbers: {unreadable}."
        )
    seen: dict[float, Any] = {}
    for key in curve:
        x = float(key)
        if x in seen:
            raise BreakpointOrderError(
                f"{attribute!r} is a curve whose x coordinate {x} is written twice, "
                f"as {seen[x]!r} and {key!r}."
            )
        seen[x] = key


_EXTENDED_FLOAT_SENTINELS = ("Infinity", "-Infinity", "NaN")


def _as_extended_float(value: object) -> ExtendedFloat | None:
    """Coerce a static attribute value to an ExtendedFloat, or None.

    Only a numeric value (or one of the ExtendedFloat sentinel strings) is a value
    in force. Anything else (a string, a bool, ``component_type``) is not, so it
    becomes ``None`` rather than leaking a non-numeric value past the return type.
    """
    if isinstance(value, bool):
        return None
    if isinstance(value, (int, float)):
        return float(value)
    if isinstance(value, str) and value in _EXTENDED_FLOAT_SENTINELS:
        return cast(ExtendedFloat, value)
    return None


class SeriesRemovalMode(StrEnum):
    """What happens to a field when its series is removed.

    A series and a static scalar share one field slot, so attaching a series
    overwrites any scalar the field held. On removal the caller chooses whether
    to bring that scalar back.
    """

    REVERT_TO_STATIC = "revert_to_static"
    """Restore the scalar the field held before the series (``None`` if none)."""

    CLEAR = "clear"
    """Leave the field unset (``None``), discarding any remembered scalar."""


class ComponentKey(NamedTuple):
    """The identity key for a component within a Network: (name, component_type).

    Used to enforce uniqueness and as the dict key in the Network's internal
    store. A NamedTuple so it is hashable, immutable, and unpackable.
    """

    name: str
    component_type: str


class ComponentModel(NamedModel):
    """Base class for component models.

    Holds metadata about a component within a Network.
    Derived classes can implement validation rules as needed and restrict extra fields as needed.
    """

    model_config = ConfigDict(extra="allow", validate_assignment=True)

    component_type: str

    unmapped: dict[str, MetadataValue] = Field(default_factory=dict)
    """Values the framework declares nothing about, carried verbatim.

    A file may hold columns its framework has no attribute for - a fork adding its
    own inputs, or a newer version. A generated model forbids attributes outside its
    registry, which is what makes an undeclared one a 422 on the write path, so these
    cannot be loose attributes without giving that up. A declared field on this base
    is carried by a generated subclass regardless, so the component keeps its type.

    Deliberately unvalidated and untyped beyond the scalar kinds: nothing here is
    declared anywhere, so there is nothing to check it against.
    """

    series_fields: ClassVar[frozenset[str]] = frozenset()
    """Attributes that may carry a per-timestep series (as well as a static
    scalar). Empty on the framework-neutral base; a framework's generated models
    override it with the capable attributes for their type."""

    curve_fields: ClassVar[frozenset[str]] = frozenset()
    """Attributes that may carry a piecewise linear curve. Empty on the
    framework-neutral base; a framework's generated models override it."""

    curve_scaled_by: ClassVar[Mapping[str, str]] = {}
    """For a curve on a per-unit axis, the capacity attribute it is scaled by.
    Empty on the framework-neutral base; a framework's generated models
    override it."""

    curve_one_sign: ClassVar[frozenset[str]] = frozenset()
    """Attributes whose curve may not cross zero. Empty on the framework-neutral
    base; a framework's generated models override it."""

    @classmethod
    def _normalise_curve_base(cls, name: str) -> str:
        """The attribute whose curve rules govern ``name``.

        A multi-port model overrides this to fold a suffixed name onto the
        attribute it expands from: ``efficiency2`` shares ``efficiency``'s x
        axis, its scaling capacity and its sign rule, and no fixed set can name
        it because the family grows per network instance. One fold rather than
        one per rule, so a rule added later cannot reach the declared names and
        quietly miss the expanded ones.
        """
        return name

    @classmethod
    def find_scaling_capacity(cls, name: str) -> str | None:
        return cls.curve_scaled_by.get(cls._normalise_curve_base(name))

    @classmethod
    def has_one_sign_rule(cls, name: str) -> bool:
        return cls._normalise_curve_base(name) in cls.curve_one_sign

    @classmethod
    def can_hold_curve(cls, name: str) -> bool:
        return cls._normalise_curve_base(name) in cls.curve_fields

    @classmethod
    def can_hold_series(cls, name: str) -> bool:
        """A subclass whose capable attributes cannot be enumerated overrides this -
        PyPSA expands a multi-port coefficient per network instance, so
        ``efficiency2`` is capable exactly when ``efficiency`` is, and no fixed
        set can list it.
        """
        return name in cls.series_fields

    _static_behind_series: dict[str, MetadataValue] = PrivateAttr(default_factory=dict)
    """The scalar a field held before a parameter overwrote it, keyed by attribute.

    A memory of this session only: it is not on the wire, because a field the
    series overwrote has nowhere to be written down. A reloaded network reverts
    to nothing rather than to the scalar the original started with.

    A series and a static scalar share one field slot, so attaching one displaces
    any scalar there. Remembering it lets ``remove_series`` revert the field to
    that scalar (its default behaviour) instead of leaving it unset. Recorded
    once, when the first series overwrites a scalar."""

    _explicit_parameters: dict[str, Parameter] = PrivateAttr(default_factory=dict)
    """Parameters kept as explicit ``Parameter`` objects, keyed by attribute.

    A series is encoded in its component field instead, and projected back into a
    ``Parameter`` on read."""

    def model_copy(self, *, update: Mapping[str, Any] | None = None, deep: bool = False) -> Any:
        """A copy with its own parameter stores.

        Pydantic copies a private attribute by reference, so without this a copy
        shares the original's parameters and writing to either changes both -
        and ``model_copy(update=...)`` is how this project updates a frozen
        model, so that is the path most likely to hit it.
        """
        copied = super().model_copy(deep=deep)
        copied._explicit_parameters = dict(self._explicit_parameters)
        copied._static_behind_series = dict(self._static_behind_series)
        # The update is applied by assignment rather than handed to pydantic:
        # __setattr__ is where an attribute's guards and its slot bookkeeping
        # live, and an update that skipped them could leave the copy holding two
        # parameters of one identity - saved, and then unloadable.
        for attribute, value in (update or {}).items():
            setattr(copied, attribute, value)
        return copied

    def __eq__(self, other: object) -> bool:
        """Two components are equal when they hold the same data.

        Pydantic's own equality compares every private attribute, which would
        include ``_static_behind_series``. That is an undo buffer for
        ``remove_series``, kept for this session only and never serialized, so a
        component that displaced a scalar would compare unequal to its own
        reloaded copy - and ``NetworkWarehouse.diff`` would report a change
        against the version just saved.
        """
        if not isinstance(other, ComponentModel):
            return NotImplemented
        return (
            type(self) is type(other)
            and self.__dict__ == other.__dict__
            and (self.__pydantic_extra__ or {}) == (other.__pydantic_extra__ or {})
            and self._explicit_parameters == other._explicit_parameters
        )

    @property
    def component_key(self) -> ComponentKey:
        """The identity a Network enforces uniqueness on. One definition so the
        incremental-add guard and the bulk-load validator can never disagree."""
        return ComponentKey(name=self.name, component_type=self.component_type)

    def __setattr__(self, name: str, value: Any) -> None:
        # Assigning a sequence to an attribute is setting a per-timestep series;
        # it must be series-capable (the component's own ``series_fields``), and
        # an empty one means "no series", so it clears the field.
        #
        # Everything else here is bookkeeping, and all of it happens *after* the
        # write: pydantic validates during the write, so doing it first would let
        # a rejected assignment take the attribute's previous value with it.
        if (
            is_curve_value(value)
            and self._is_an_attribute_name(name)
            and type(self).can_hold_curve(name)
        ):
            # Kept off the field, so the generic path below never runs and never
            # releases the slot this fills. A mapping the attribute cannot hold
            # falls through instead, and pydantic refuses it by name.
            x_values, values = normalise_curve(value, name)
            self.set_parameter(
                Parameter(
                    attribute=name,
                    value_kind=ValueKind.CURVE,
                    x_values=x_values,
                    values=values,
                )
            )
            return

        if self._is_an_attribute_name(name):
            self._validate_no_displaced_curve(name, value)

        if is_series_value(value):
            self._validate_attribute_spelling(name)
            if not type(self).can_hold_series(name):
                raise ValueError(f"attribute {name!r} is not series-capable for this component")
            if len(value) == 0:
                self._clear_field(name)
            else:
                displaced = getattr(self, name, None)
                super().__setattr__(name, value)
                self._remember_displaced_static(name, displaced)
            self._release_explicit_slot(name)
            return

        # Assignment is the other write path into an attribute, and without this
        # a second spelling is accepted here, saved, and refused only on reload.
        if name not in ("name", "component_type"):
            self._validate_attribute_spelling(name)
        replaced_a_series = is_series_value(getattr(self, name, None))
        super().__setattr__(name, value)
        displaced_a_constant = self._release_explicit_slot(name)
        if replaced_a_series or displaced_a_constant:
            # The scalar remembered behind whatever was there is now obsolete:
            # this value is the field's static one, so a later remove_series must
            # revert to it rather than to something written before it.
            self._static_behind_series.pop(name, None)

    def _validate_no_displaced_curve(self, name: str, value: Any) -> None:
        """Every write below the curve branch releases the explicit slot, which
        is where a curve lives, so each would drop one without saying so.

        ``set_parameter`` refuses the same replacement. Assignment and
        ``model_copy(update=...)`` reach the slot through here instead, so the
        guard has to sit on both paths or the two disagree.
        """
        held = self.find_parameter(name)
        if held is None or held.value_kind is not ValueKind.CURVE:
            return
        written = "series" if is_series_value(value) else "constant"
        raise ValueError(
            f"attribute {name!r} already holds a curve; remove it before writing a {written}"
        )

    @model_validator(mode="before")
    @classmethod
    def _validate_written_curves(cls, data: Any) -> Any:
        """Runs before field validation, which is the only moment a written
        curve's keys are still exactly what the caller sent."""
        if not isinstance(data, Mapping):
            return data
        for attribute, value in data.items():
            if (
                isinstance(attribute, str)
                and is_curve_value(value)
                and cls.can_hold_curve(attribute)
            ):
                _validate_written_breakpoints(attribute, value)
        return data

    @model_validator(mode="after")
    def _lift_written_curves_into_parameters(self) -> ComponentModel:
        """A curve is two arrays and a field holds one, so it cannot stay there.

        The mapping is an input form. It becomes a curve ``Parameter``, which is
        the slot a constant uses, and the field is cleared.
        """
        for attribute, value in list(self._list_written_curves()):
            x_values, values = normalise_curve(value, attribute)
            self._clear_field(attribute)
            self.set_parameter(
                Parameter(
                    attribute=attribute,
                    value_kind=ValueKind.CURVE,
                    x_values=x_values,
                    values=values,
                )
            )
        return self

    def _list_written_curves(self) -> list[tuple[str, Mapping[Any, Any]]]:
        # Only these names can hold one. `_validate_metadata` has already refused
        # a mapping anywhere else, and this runs on every validated assignment,
        # so scanning all the fields would walk fifty names to find nothing.
        # `unmapped` is a mapping and is not an attribute, hence the exclusion.
        extra = self.__pydantic_extra__ or {}
        held = [(name, getattr(self, name, None)) for name in type(self).curve_fields]
        candidates = [*held, *((k, v) for k, v in extra.items() if k not in _NOT_ATTRIBUTES)]
        return [(name, v) for name, v in candidates if is_curve_value(v)]

    @model_validator(mode="after")
    def _coerce_series_to_tuples(self) -> ComponentModel:
        # A series set at construction arrives as a raw sequence; coerce it to an
        # immutable tuple of sentinels, and treat an empty series as "no series"
        # (clear the field). Assignment and set_parameter store directly and do
        # not reach here; construction has no prior scalar to remember.
        for attribute in type(self).model_fields:
            self._normalise_constructed_series(attribute, getattr(self, attribute, None))
        extra = self.__pydantic_extra__
        if extra is not None:
            for attribute, value in list(extra.items()):
                self._normalise_constructed_series(attribute, value)
        return self

    def _normalise_constructed_series(self, attribute: str, value: Any) -> None:
        if not is_series_value(value):
            return
        coerced = normalise_series(value)
        if len(coerced) == 0:
            self._write_field(attribute, None)
        elif not isinstance(value, tuple) or coerced != value:
            self._write_field(attribute, coerced)

    @property
    def metadata(self) -> dict[str, MetadataValue]:
        # `unmapped` is excluded with the identity fields: metadata is a flat mapping
        # of attribute to scalar, and nesting a dict inside it would break every
        # consumer that reads a value straight out of it.
        model_fields = {
            f: getattr(self, f) for f in self.model_fields_set if f not in _NOT_ATTRIBUTES
        }
        dict_or_none = self.model_extra
        meta = {} if dict_or_none is None else dict_or_none
        unfiltered = {**model_fields, **meta}
        # Series-valued fields are not metadata; they are projected as parameters
        # and carried in the network-level parameters list, never in component
        # metadata (a year of hourly values does not belong here).
        return {k: v for k, v in unfiltered.items() if v is not None and not is_series_value(v)}

    def serialize_write_body(self) -> dict[str, Any]:
        """Sparse wire body: explicitly set fields plus the identity fields.

        ``exclude_unset`` keeps unset attributes off the wire so registry
        defaults are never materialised, and ``exclude_none`` treats a
        field explicitly set to ``None`` as omitted — write bodies have no
        nullable fields, so ``None`` can only mean "not set". Series-valued
        fields are excluded: a series travels in the network-level parameters
        list, not in a component body. ``name`` and ``component_type`` are
        always included because every write body requires them.
        """
        dumped: dict[str, Any] = self.model_dump(exclude_unset=True, exclude_none=True)
        data = {k: v for k, v in dumped.items() if not is_series_value(v)}
        data.update(self._serialize_curves())
        data["name"] = self.name
        data["component_type"] = self.component_type
        # An empty `unmapped` is left out: the write path refuses this field, so
        # emitting it would make a body that was just read back a 422 when sent.
        if not data.get("unmapped"):
            data.pop("unmapped", None)
        return data

    def serialize_stored_body(self) -> dict[str, Any]:
        """The component's serialized body for a network dump.

        Every non-None field except series-valued ones: a series travels in the
        network-level parameters list (see ``serialize_parameters``), never in a
        component body, so it is not emitted twice.

        Keys are sorted, because an extra field keeps the order it was assigned
        in and two components holding the same values have to serialize to the
        same bytes.
        """
        dumped = self.model_dump(exclude_none=True)
        stored = {k: dumped[k] for k in sorted(dumped) if not is_series_value(dumped[k])}
        # An empty `unmapped` says nothing, and keeping it would add a key to every
        # component of every stored network the first time each is saved again.
        if not stored.get("unmapped"):
            stored.pop("unmapped", None)
        return stored

    @model_validator(mode="before")
    @classmethod
    def _validate_metadata(cls, value: Any, info: ValidationInfo) -> Any:
        if not isinstance(value, dict):
            return value
        # On validated assignment (``info.field_name`` set) only the assigned
        # attribute is new: ``__setattr__`` already rejected a series on a
        # non-capable attribute, so re-check just that field's type here. On
        # construction (``field_name is None``) every attribute is new, so check
        # all. This deliberately does not re-scan pre-existing stored series: a
        # generic component can legitimately hold a series on an attribute its own
        # ``series_fields`` does not list (it was validated when the series was
        # written), and re-scanning would reject a later static mutation.
        if info.field_name is not None:
            items = [(info.field_name, value[info.field_name])] if info.field_name in value else []
        else:
            items = list(value.items())
            # Construction is the third write path. Two spellings given together
            # would both be stored, and the component saves and then cannot be
            # loaded, so they are refused here rather than on the way back.
            named = [k for k, _ in items if k not in _NOT_ATTRIBUTES]
            lowered = sorted(k.lower() for k in named)
            repeated = {k for k in lowered if lowered.count(k) > 1}
            if repeated:
                raise ValueError(
                    f"attributes {', '.join(sorted(repeated))} are given more than once, "
                    f"differing only by case, so the two would each hold half the data."
                )
        for k, v in items:
            if k in _NOT_ATTRIBUTES or v is None:
                continue
            if is_curve_value(v):
                if not cls.can_hold_curve(k):
                    raise ValueError(f"attribute {k!r} is not curve-capable for this component")
                continue
            if is_series_value(v):
                # A series is only valid on a series-capable attribute.
                if not cls.can_hold_series(k):
                    raise ValueError(f"attribute {k!r} is not series-capable for this component")
                continue
            if not cls.is_metadata_value(v):
                raise ValueError(
                    f"Value for {k} is not of a currently supported metadata type ({type(v)})."
                )
        return value

    @classmethod
    def is_metadata_value(cls, value: Any) -> bool:
        """Check if a value is valid for this model."""
        return is_metadata_value(value)

    # -- parameters ---------------------------------------------------------

    def set_parameter(
        self,
        parameter: Parameter,
        *,
        check_capability: bool = True,
        capable: frozenset[str] | None = None,
    ) -> Parameter | None:
        """Attach a parameter, replacing any on the same attribute.

        Returns the displaced parameter, or None. A series goes in the component
        field, and a series holding no values clears it; a constant is kept as an
        explicit parameter. Refuses an attribute a held one differs from only by
        case.

        ``check_capability`` rejects a series on an attribute this component's own
        ``series_fields`` does not list - the same local check ``__setattr__``
        applies to direct assignment. It is lowered when the caller has already
        resolved capability (framework-first on replacement) or trusts write-time
        validation (restore of a generic component whose ``series_fields`` may be
        empty even though the attribute was capable when written).

        ``capable`` is checked alongside the component's own ``can_hold_series``,
        not instead of it. A component cannot reach its framework, so a framework
        that declares capability without generated classes is invisible to it:
        the caller resolves capability once, through ``get_series_fields``,
        and passes it here. The two are unioned because a resolved set can be
        *incomplete* rather than exhaustive - a multi-port type expands its
        attributes per network instance, so no set names them all, and reading
        that absence as a denial would refuse a legitimate write.
        """
        self._validate_attribute_spelling(parameter.attribute)
        holds_a_series = parameter.value_kind is ValueKind.SERIES
        allowed = type(self).series_fields if capable is None else capable
        # The union of the two, not one instead of the other. A resolved set is
        # incomplete rather than exhaustive for a type whose ports expand per
        # network instance: nothing can enumerate `efficiency2`.
        accepted = parameter.attribute in allowed or type(self).can_hold_series(parameter.attribute)
        if check_capability and holds_a_series and not accepted:
            raise ValueError(
                f"attribute {parameter.attribute!r} is not series-capable for this component"
            )
        # Only the component answers this. ``capable`` carries series capability,
        # resolved from the framework, and a series-capable attribute is not
        # thereby curve-capable.
        if (
            check_capability
            and parameter.value_kind is ValueKind.CURVE
            and not type(self).can_hold_curve(parameter.attribute)
        ):
            raise ValueError(
                f"attribute {parameter.attribute!r} is not curve-capable for this component"
            )
        displaced = self.find_parameter(parameter.attribute)
        if (
            displaced is not None
            and displaced.value_kind is ValueKind.CURVE
            and parameter.value_kind is not ValueKind.CURVE
        ):
            # One slot holds one of them, so this would drop the curve.
            raise ValueError(
                f"attribute {parameter.attribute!r} already holds a curve; remove it "
                f"before writing a {parameter.value_kind.value}"
            )
        if holds_a_series:
            self._release_explicit_slot(parameter.attribute)
            self._store_series(parameter.attribute, parameter.values)
        elif parameter.value_kind is ValueKind.CONSTANT or parameter.value_kind is ValueKind.CURVE:
            # The field carries values alone, with nowhere to say they are not a
            # series and no second array for a curve's x coordinates.
            self._explicit_parameters[parameter.attribute] = parameter
            # The component field is the other half of this slot: empty it,
            # remembering the scalar it held so removal can revert to it.
            self._remember_displaced_static(
                parameter.attribute, getattr(self, parameter.attribute, None)
            )
            self._write_field(parameter.attribute, None)
        else:
            # Tested on the kind rather than on "not a series" so that a kind added
            # later fails here instead of being stored as though it were a constant.
            raise ValueError(f"no store for value kind {parameter.value_kind!r}")
        return displaced

    def _validate_attribute_spelling(self, attribute: str) -> None:
        held = (
            set(self._explicit_parameters)
            | set(type(self).model_fields)
            | set(self.__pydantic_extra__ or {})
        )
        clash = next(
            (other for other in held if other != attribute and other.lower() == attribute.lower()),
            None,
        )
        if clash is not None:
            raise AttributeCollisionError(
                f"{self.name!r} already holds {clash!r}; {attribute!r} differs from it "
                f"only by case, so the two would each hold half the data."
            )

    def _release_explicit_slot(self, attribute: str) -> bool:
        # The component field and the explicit entry are one logical slot, so
        # writing either must empty the other, or the attribute holds two
        # parameters with identical identity and the network saves but cannot be
        # reloaded. Reports whether an entry was there.
        return self._explicit_parameters.pop(attribute, None) is not None

    def find_parameter(self, attribute: str) -> Parameter | None:
        """The parameter attached to this attribute, or None."""
        found = self._explicit_parameters.get(attribute)
        if found is not None:
            return found
        value = getattr(self, attribute, None)
        if not is_series_value(value):
            return None
        return Parameter(attribute=attribute, values=tuple(value))

    def find_value(self, attribute: str) -> ExtendedFloat | tuple[ExtendedFloat, ...] | None:
        """The value in force for an attribute: series if present, else static.

        Returns the attached series when there is one, else the static scalar,
        else ``None``. The registry default is not materialised: a missing static
        value stays ``None``.

        A constant is consulted, and reads as its single value.

        A curve reads as ``None``. It has no value in force: which value applies
        depends on a quantity the solver chooses. Returning its y values here
        would hand back a tuple no different in shape from a series. Read it
        with ``find_parameter`` instead.
        """
        parameter = self.find_parameter(attribute)
        if parameter is not None:
            if parameter.value_kind is ValueKind.CURVE:
                return None
            if parameter.value_kind is ValueKind.CONSTANT:
                # A constant is one value, so it reads as that value rather than
                # as a tuple holding it - otherwise every caller has to unwrap.
                return parameter.values[0] if parameter.values else None
            return parameter.values
        return _as_extended_float(getattr(self, attribute, None))

    def _serialize_curves(self) -> dict[str, dict[float, ExtendedFloat]]:
        """A curve is written in the component body and has no other wire home, so
        it has to come back in one: a body read back must be a body that can be
        sent again.
        """
        return {
            attribute: dict(zip(parameter.x_values, parameter.values, strict=True))
            for attribute, parameter in self._explicit_parameters.items()
            if parameter.value_kind is ValueKind.CURVE
        }

    def list_attribute_names(self) -> list[str]:
        """A column kept in ``unmapped`` is not one of these."""
        held = (
            *type(self).model_fields,
            *(self.__pydantic_extra__ or {}),
            *self._explicit_parameters,
        )
        return [name for name in dict.fromkeys(held) if name not in _NOT_ATTRIBUTES]

    def remove_series(
        self,
        attribute: str,
        *,
        mode: SeriesRemovalMode = SeriesRemovalMode.REVERT_TO_STATIC,
    ) -> Parameter | None:
        """Remove and return a parameter, or None if there is none.

        Also removes a constant. ``mode`` decides what the field becomes:
        ``REVERT_TO_STATIC`` (the default) restores the scalar the field held
        beforehand, ``CLEAR`` leaves it unset.
        """
        removed = self._explicit_parameters.pop(attribute, None)
        if removed is None:
            removed = self.find_parameter(attribute)
        if removed is None:
            return None
        # The removed parameter shared the field's slot, so it may have displaced
        # a scalar - revert to it unless asked to clear.
        remembered = self._static_behind_series.pop(attribute, None)
        self._write_field(
            attribute, remembered if mode is SeriesRemovalMode.REVERT_TO_STATIC else None
        )
        return removed

    def drop_outputs(self, component_type: ComponentType) -> None:
        self._drop_output_parameters(component_type)
        self._drop_output_extras(component_type)

    def _drop_output_parameters(self, component_type: ComponentType) -> None:
        for parameter in self.parameters:
            if component_type.is_output_attribute(parameter.attribute):
                self.remove_series(parameter.attribute)

    def _drop_output_extras(self, component_type: ComponentType) -> None:
        """A generated class forbids an extra, so only a generic component holds an
        output here that ``remove_series`` cannot see."""
        named = [
            attribute
            for attribute in self.model_extra or {}
            if component_type.is_output_attribute(attribute)
        ]
        for attribute in named:
            delattr(self, attribute)

    @property
    def parameters(self) -> tuple[Parameter, ...]:
        """Every parameter attached to this component, from both stores.

        Constants as well as series. Ordered by attribute so the network's
        assembled list is deterministic.
        """
        projected: list[Parameter] = [
            Parameter(attribute=attribute, values=tuple(getattr(self, attribute)))
            for attribute in self._series_field_names()
        ]
        projected += self._explicit_parameters.values()
        return tuple(sorted(projected, key=lambda p: p.attribute))

    @property
    def has_parameters(self) -> bool:
        """Whether any parameter is attached, in either store."""
        return bool(self._series_field_names()) or bool(self._explicit_parameters)

    def serialize_parameters(self) -> list[dict[str, Any]]:
        """Each attached parameter as a wire dict, in attribute order.

        No component identity: the network adds ``component_type`` /
        ``component_name`` when it assembles the network-level parameters list.
        """
        return [parameter.model_dump() for parameter in self.parameters]

    def add_serialized_parameter(self, body: Mapping[str, Any]) -> None:
        """Reconstruct a parameter from its wire body and attach it (restore path).

        ``body`` is one serialized parameter with its component identity already
        stripped. Rejects a second parameter on the same attribute - a duplicate
        in the payload - and trusts the write-time capability validation.

        Also rejects an entry holding no values. In memory that means "clear this
        attribute", but nothing here can write one: clearing removes the entry, and
        a constant holding no values cannot be constructed. On the wire it is a
        hand edit or corruption, and accepting it would drop the entry silently.
        """
        if not body.get("values", ()):
            raise ValueError(
                f"parameter {body.get('attribute')!r} on component {self.name!r} of type "
                f"{self.component_type!r} holds no values; a stored parameter holds at "
                f"least one."
            )
        try:
            parameter = Parameter.model_validate(body)
        except ValidationError as refused:
            # The identity was stripped before `body` got here, so pydantic's own
            # error names only the offending key. A stored network holds hundreds
            # of these, and there is no migration path: without the component and
            # attribute the operator cannot tell which entry to repair.
            raise ValueError(
                f"parameter {body.get('attribute')!r} on component {self.name!r} of type "
                f"{self.component_type!r} was refused: {refused}"
            ) from refused
        if self.find_parameter(parameter.attribute) is not None:
            raise ValueError(
                f"duplicate parameter for attribute {parameter.attribute!r} on "
                f"component {self.name!r}"
            )
        self.set_parameter(parameter, check_capability=False)

    def _series_field_names(self) -> list[str]:
        """The attributes whose current value is a series."""
        names = [f for f in type(self).model_fields if is_series_value(getattr(self, f, None))]
        extra = self.__pydantic_extra__ or {}
        names += [k for k, v in extra.items() if is_series_value(v)]
        return names

    def _store_series(self, attribute: str, values: tuple[ExtendedFloat, ...]) -> None:
        # An empty series means "no series": clear the field. Otherwise remember
        # the displaced scalar (so remove_series can revert) and store the tuple.
        if len(values) == 0:
            self._clear_field(attribute)
            return
        self._remember_displaced_static(attribute, getattr(self, attribute, None))
        self._write_field(attribute, tuple(values))

    def _remember_displaced_static(self, attribute: str, displaced: Any) -> None:
        # Record the scalar a field held the first time a series overwrites it, so
        # remove_series can revert to it. A series replacing a series (or a
        # second overwrite) must not disturb the remembered scalar. The caller
        # passes what the field held, read before the write, so an assignment
        # pydantic rejects records nothing.
        if (
            displaced is not None
            and not is_series_value(displaced)
            and attribute not in self._static_behind_series
        ):
            self._static_behind_series[attribute] = displaced

    def _clear_field(self, attribute: str) -> None:
        """Unset the field and discard any scalar remembered behind its series."""
        self._static_behind_series.pop(attribute, None)
        self._write_field(attribute, None)

    @staticmethod
    def _is_an_attribute_name(name: str) -> bool:
        """A private attribute and the identity fields are not component
        attributes, and a private one holds a mapping of its own."""
        return not name.startswith("_") and name not in _NOT_ATTRIBUTES

    def _write_field(self, attribute: str, value: Any) -> None:
        # Write straight into storage, bypassing the __setattr__ capability guard
        # and validation: the caller has already decided the value is legitimate,
        # and a direct write guarantees a series stays a tuple even for an extra
        # (undeclared) attribute, which validated assignment would relax to a list.
        # ``value`` None means "unset the field" (remove series / revert to no
        # scalar); a scalar reverts to a static; a tuple stores a series.
        if attribute in type(self).model_fields:
            self.__dict__[attribute] = value
            if value is None:
                self.__pydantic_fields_set__.discard(attribute)
            else:
                self.__pydantic_fields_set__.add(attribute)
        elif value is None:
            if self.__pydantic_extra__ is not None:
                self.__pydantic_extra__.pop(attribute, None)
            self.__pydantic_fields_set__.discard(attribute)
        else:
            extra = self.__pydantic_extra__
            if extra is None:
                extra = {}
                object.__setattr__(self, "__pydantic_extra__", extra)
            extra[attribute] = value


class ComponentType(NamedModel):
    """a type of component within a Framework"""

    framework_name: str = Field(description="Name of the defining framework")

    @property
    def framework(self) -> Framework:
        """The Framework that the component is defined in"""
        from tz_ps_models.framework import Framework

        return Framework.get(self.framework_name)

    list_name: str = Field(description="Plural name of the component type, used for list names")

    description: str = Field(default_factory=str, description="Description of the component type")

    parameter_types: tuple[ParameterType, ...] = Field(
        default=(),
        description="The parameter types this component type supports",
    )

    @field_serializer("parameter_types")
    def _serialize_parameter_types(self, data: tuple[ParameterType, ...]) -> list[dict[str, Any]]:
        return [pt.model_dump() for pt in data]

    expanded_output_pattern: str | None = Field(
        default=None,
        description="Regex matching solved outputs beyond those parameter_types names",
    )
    """None where every output this type reports is a declared ParameterType.

    A framework that grows attributes per component instance sets it instead: PyPSA
    expands a multi-port flow, so a three-port link reports ``p2`` and a four-port one
    ``p3``, and no fixed list of parameter types reaches either.
    """

    def is_output_attribute(self, attribute: str) -> bool:
        declared = any(
            parameter_type.name == attribute and parameter_type.is_output_field
            for parameter_type in self.parameter_types
        )
        return declared or self._is_expanded_output_attribute(attribute)

    def _is_expanded_output_attribute(self, attribute: str) -> bool:
        """Whether ``attribute`` is a solved output this type grows per component
        instance, which ``parameter_types`` cannot name."""
        if self.expanded_output_pattern is None:
            return False
        return re.compile(self.expanded_output_pattern).match(attribute) is not None

    @property
    def series_fields(self) -> frozenset[str]:
        """The *input* attributes that may carry a per-timestep series — the
        import capability — derived from the parameter types that support a
        series and are not solver outputs."""
        return frozenset(
            pt.name
            for pt in self.parameter_types
            if pt.series_support is not SeriesSupport.NONE and not pt.is_output_field
        )


ComponentModelType = TypeVar("ComponentModelType", bound=ComponentModel)


def get_component_type_name(component_class: type[ComponentModel]) -> str:
    """The ``component_type`` a component class declares as its field default."""
    _validate_component_class(component_class)
    field = component_class.model_fields.get("component_type")
    default = None if field is None else field.default
    if not isinstance(default, str) or not default:
        raise TypeError(
            f"{component_class.__name__} declares no component_type default, "
            "so it cannot name a component type"
        )
    return default


def _validate_component_class(component_class: type[ComponentModel]) -> None:
    if not (isinstance(component_class, type) and issubclass(component_class, ComponentModel)):
        raise TypeError(
            f"component class must be a ComponentModel subclass, not {component_class!r}"
        )
