from __future__ import annotations

import re
from collections.abc import Mapping, Sequence
from enum import StrEnum
from typing import TYPE_CHECKING, Any, ClassVar, NamedTuple, TypeAlias, TypeGuard, TypeVar, cast

from pydantic import (
    ConfigDict,
    Field,
    PrivateAttr,
    ValidationInfo,
    field_serializer,
    model_validator,
)

from tz_ps_models.errors import AttributeCollisionError
from tz_ps_models.parameter import (
    Coordinates,
    Parameter,
    ParameterType,
    ValueKind,
    _finite_or_sentinel,
    coordinates_key,
    normalise_coordinates,
)
from tz_ps_models.types import ExtendedFloat, NamedModel

if TYPE_CHECKING:
    from tz_ps_models.framework import Framework

# bool must come before float: in Python bool is a subclass of int, and Pydantic
# would otherwise coerce True/False to 1.0/0.0 if float were matched first.
# likewise int must come before float, for the same reason.
MetadataValue: TypeAlias = bool | int | float | str

# Declared fields that are not component attributes: two identify the component,
# and `unmapped` holds a mapping rather than one attribute's value.
_NOT_ATTRIBUTES = ("name", "component_type", "unmapped")


def _is_series_without_coordinates(parameter: Parameter) -> bool:
    """Whether a component field can represent this parameter directly.

    A field carrying a series carries the values alone, with nowhere to record
    coordinates or a kind.
    """
    return parameter.value_kind is ValueKind.SERIES and not parameter.has_coordinates


def _is_series_value(value: Any) -> TypeGuard[list[Any] | tuple[Any, ...]]:
    """Whether a stored attribute value is a per-timestep series.

    A series is an ordered sequence of values; a static metadata value is a
    scalar (bool/int/float/str). A string or bytes is a scalar, never a series.
    """
    return isinstance(value, (list, tuple)) and not isinstance(value, (str, bytes))


def _coerce_series(value: Sequence[Any]) -> tuple[ExtendedFloat, ...]:
    """A series as an immutable tuple with non-finite floats mapped to sentinels."""
    return tuple(_finite_or_sentinel(item) for item in value)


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


class SeriesRemoval(StrEnum):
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

    @classmethod
    def accepts_series(cls, name: str) -> bool:
        """Whether ``name`` may hold a per-timestep series on this component.

        A subclass whose capable attributes cannot be enumerated overrides this -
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

    A parameter at no coordinates and a static scalar share one field slot, so
    attaching one displaces any scalar there. Remembering it lets ``remove_series`` revert
    the field to that scalar (its default behaviour) instead of leaving it unset.
    Recorded once, when the first series overwrites a scalar."""

    _explicit_parameters: dict[tuple[str, str], Parameter] = PrivateAttr(default_factory=dict)
    """Parameters kept as explicit ``Parameter`` objects, keyed by
    ``(attribute, coordinates_key)``.

    A series without coordinates is encoded in its component field instead, and
    projected back into a ``Parameter`` on read."""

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
        if _is_series_value(value):
            self._reject_a_second_spelling(name)
            if not type(self).accepts_series(name):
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
            self._reject_a_second_spelling(name)
        replaced_a_series = _is_series_value(getattr(self, name, None))
        super().__setattr__(name, value)
        displaced_a_constant = self._release_explicit_slot(name)
        if replaced_a_series or displaced_a_constant:
            # The scalar remembered behind whatever was there is now obsolete:
            # this value is the field's static one, so a later remove_series must
            # revert to it rather than to something written before it.
            self._static_behind_series.pop(name, None)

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
        if not _is_series_value(value):
            return
        coerced = _coerce_series(value)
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
        return {k: v for k, v in unfiltered.items() if v is not None and not _is_series_value(v)}

    def to_wire(self) -> dict[str, Any]:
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
        data = {k: v for k, v in dumped.items() if not _is_series_value(v)}
        data["name"] = self.name
        data["component_type"] = self.component_type
        # An empty `unmapped` is left out: the write path refuses this field, so
        # emitting it would make a body that was just read back a 422 when sent.
        if not data.get("unmapped"):
            data.pop("unmapped", None)
        return data

    def wire_body(self) -> dict[str, Any]:
        """The component's serialized body for a network dump.

        Every non-None field except series-valued ones: a series travels in the
        network-level parameters list (see ``parameter_wire_bodies``), never in a
        component body, so it is not emitted twice.
        """
        stored = {
            k: v for k, v in self.model_dump(exclude_none=True).items() if not _is_series_value(v)
        }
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
            if _is_series_value(v):
                # A series is only valid on a series-capable attribute.
                if not cls.accepts_series(k):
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
        return isinstance(value, (bool, int, float, str))

    # -- parameters ---------------------------------------------------------

    def set_parameter(
        self,
        parameter: Parameter,
        *,
        check_capability: bool = True,
        capable: frozenset[str] | None = None,
    ) -> Parameter | None:
        """Attach a parameter, replacing any at the same attribute and coordinates.

        Returns the displaced parameter, or None. A series without coordinates
        goes in the component field; anything else is kept as an explicit
        parameter, unless it holds no values, which removes it. Refuses an
        attribute a held one differs from only by case.

        ``check_capability`` rejects a series on an attribute this component's own
        ``series_fields`` does not list - the same local check ``__setattr__``
        applies to direct assignment. It is lowered when the caller has already
        resolved capability (framework-first on replacement) or trusts write-time
        validation (restore of a generic component whose ``series_fields`` may be
        empty even though the attribute was capable when written).

        ``capable`` is checked alongside the component's own ``accepts_series``,
        not instead of it. A component cannot reach its framework, so a framework
        that declares capability without generated classes is invisible to it:
        the caller resolves capability once, through ``resolve_series_fields``,
        and passes it here. The two are unioned because a resolved set can be
        *incomplete* rather than exhaustive - a multi-port type expands its
        attributes per network instance, so no set names them all, and reading
        that absence as a denial would refuse a legitimate write.
        """
        self._reject_a_second_spelling(parameter.attribute)
        governs_this = parameter.value_kind is ValueKind.SERIES
        allowed = type(self).series_fields if capable is None else capable
        # The union of the two, not one instead of the other. A resolved set is
        # incomplete rather than exhaustive for a type whose ports expand per
        # network instance: nothing can enumerate `efficiency2`.
        accepted = parameter.attribute in allowed or type(self).accepts_series(parameter.attribute)
        if check_capability and governs_this and not accepted:
            raise ValueError(
                f"attribute {parameter.attribute!r} is not series-capable for this component"
            )
        displaced = self.get_parameter(parameter.attribute, parameter.coordinates)
        if _is_series_without_coordinates(parameter):
            self._release_explicit_slot(parameter.attribute)
            self._store_series(parameter.attribute, parameter.values)
        else:
            key = self._key(parameter.attribute, parameter.coordinates)
            # An empty series means "no series" in the component field too, so it
            # removes the entry rather than storing a parameter holding nothing.
            if parameter.values:
                self._explicit_parameters[key] = parameter
            else:
                self._explicit_parameters.pop(key, None)
            if not parameter.has_coordinates:
                # The component field is the other half of this slot: empty it,
                # remembering the scalar it held so removal can revert to it.
                self._remember_displaced_static(
                    parameter.attribute, getattr(self, parameter.attribute, None)
                )
                self._write_field(parameter.attribute, None)
        return displaced

    def _reject_a_second_spelling(self, attribute: str) -> None:
        held = (
            {name for name, _ in self._explicit_parameters}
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
        # At no coordinates the component field and the explicit entry are one
        # logical slot, so writing either must empty the other, or the attribute
        # holds two parameters with identical identity and the network saves but
        # cannot be reloaded. Reports whether an entry was there.
        return self._explicit_parameters.pop(self._key(attribute, ()), None) is not None

    @staticmethod
    def _key(attribute: str, coordinates: Coordinates) -> tuple[str, str]:
        # Normalise here as well as on the Parameter: a caller reading by
        # coordinates writes them the way their data does, not the way the
        # stored parameter happens to have been built.
        return (attribute, coordinates_key(normalise_coordinates(coordinates)))

    def get_parameter(self, attribute: str, coordinates: Coordinates = ()) -> Parameter | None:
        """The parameter attached to this attribute at these coordinates, or None."""
        found = self._explicit_parameters.get(self._key(attribute, coordinates))
        if found is not None:
            return found
        if coordinates:
            return None
        value = getattr(self, attribute, None)
        if not _is_series_value(value):
            return None
        return Parameter(attribute=attribute, values=tuple(value))

    def parameters_for(self, attribute: str) -> tuple[Parameter, ...]:
        """Every parameter held for an attribute, across all of its coordinates.

        A lookup by attribute alone cannot answer with one parameter once several
        coordinate combinations exist, and answering with an arbitrary one would
        lose data as silently as holding only one did.
        """
        held = [p for (name, _), p in self._explicit_parameters.items() if name == attribute]
        if not any(not p.has_coordinates for p in held):
            without_coordinates = self.get_parameter(attribute)
            if without_coordinates is not None:
                held.append(without_coordinates)
        return tuple(sorted(held, key=lambda p: p.coordinates_key))

    def effective_value(self, attribute: str) -> ExtendedFloat | tuple[ExtendedFloat, ...] | None:
        """The value in force for an attribute: series if present, else static.

        Returns the attached series when there is one, else the static scalar,
        else ``None``. The registry default is not materialised: a missing static
        value stays ``None``.

        Parameters *at coordinates* are deliberately not consulted. An attribute
        with several coordinate combinations has no single value in force - which
        one would ``capacity_factor`` be, the day slice or the night one - so
        reading those goes through ``parameters_for``, which returns all of them.
        A constant at no coordinates is consulted, and reads as its single value.
        """
        parameter = self.get_parameter(attribute)
        if parameter is not None:
            if parameter.value_kind is ValueKind.CONSTANT:
                # A constant is one value, so it reads as that value rather than
                # as a tuple holding it - otherwise every caller has to unwrap.
                return parameter.values[0] if parameter.values else None
            return parameter.values
        return _as_extended_float(getattr(self, attribute, None))

    def attribute_spelled(self, attribute: str) -> str | None:
        """How this component spells an attribute, ignoring case, or None.

        A framework and a caller may disagree on case - the OSeMOSYS importer
        stores ``CapitalCost`` while a notebook asks for ``capitalcost`` - and a
        lookup that misses reads as "nothing held" rather than as a miss.
        """
        wanted = attribute.lower()
        for name in (*type(self).model_fields, *(self.__pydantic_extra__ or {})):
            if name.lower() == wanted:
                return name
        for name, _ in self._explicit_parameters:
            if name.lower() == wanted:
                return name
        return None

    def holds_a_value(self, attribute: str) -> bool:
        """Whether this component states anything for an attribute.

        Distinct from ``effective_value``, which answers with a number and so
        reports ``None`` for a value that is stated but is not numeric - a
        boolean flag, a string. A default must only fill in for a component that
        states nothing, so absence is asked here rather than inferred from a
        ``None`` value.
        """
        if self.parameters_for(attribute):
            return True
        return getattr(self, attribute, None) is not None

    def remove_series(
        self,
        attribute: str,
        *,
        coordinates: Coordinates = (),
        mode: SeriesRemoval = SeriesRemoval.REVERT_TO_STATIC,
    ) -> Parameter | None:
        """Remove and return a parameter, or None if there is none.

        ``coordinates`` picks which one; at no coordinates this also removes a
        constant. ``mode`` applies only there, because only there does a
        parameter share the field's slot: ``REVERT_TO_STATIC`` (the default)
        restores the scalar the field held beforehand, ``CLEAR`` leaves it unset.
        At coordinates the field is untouched and ``mode`` does not apply.
        """
        if coordinates:
            return self._explicit_parameters.pop(self._key(attribute, coordinates), None)
        removed = self._explicit_parameters.pop(self._key(attribute, ()), None)
        if removed is None:
            removed = self.get_parameter(attribute)
        if removed is None:
            return None
        # At no coordinates the removed parameter shared the field's slot, so it
        # may have displaced a scalar - revert to it unless asked to clear.
        remembered = self._static_behind_series.pop(attribute, None)
        self._write_field(attribute, remembered if mode is SeriesRemoval.REVERT_TO_STATIC else None)
        return removed

    @property
    def parameters(self) -> tuple[Parameter, ...]:
        """Every parameter attached to this component, from both stores.

        Several per attribute where it is held at coordinates, and constants as
        well as series. Ordered by attribute and coordinates so the network's
        assembled list is deterministic.
        """
        projected: list[Parameter] = [
            Parameter(attribute=attribute, values=tuple(getattr(self, attribute)))
            for attribute in self._series_field_names()
        ]
        projected += self._explicit_parameters.values()
        return tuple(sorted(projected, key=lambda p: (p.attribute, p.coordinates_key)))

    @property
    def has_parameters(self) -> bool:
        """Whether any parameter is attached, in either store."""
        return bool(self._series_field_names()) or bool(self._explicit_parameters)

    def parameter_wire_bodies(self) -> list[dict[str, Any]]:
        """Each attached parameter as a wire dict, in attribute order.

        No component identity: the network adds ``component_type`` /
        ``component_name`` when it assembles the network-level parameters list.
        """
        return [parameter.model_dump() for parameter in self.parameters]

    def attach_from_wire(self, body: Mapping[str, Any]) -> None:
        """Reconstruct a parameter from its wire body and attach it (restore path).

        ``body`` is one serialized parameter with its component identity already
        stripped. Rejects a second parameter at the same attribute *and*
        coordinates - a duplicate in the payload - and trusts the write-time
        capability validation.
        """
        parameter = Parameter.model_validate(body)
        if self.get_parameter(parameter.attribute, parameter.coordinates) is not None:
            raise ValueError(
                f"duplicate parameter for attribute {parameter.attribute!r} on "
                f"component {self.name!r}"
            )
        self.set_parameter(parameter, check_capability=False)

    def _series_field_names(self) -> list[str]:
        """The attributes whose current value is a series."""
        names = [f for f in type(self).model_fields if _is_series_value(getattr(self, f, None))]
        extra = self.__pydantic_extra__ or {}
        names += [k for k, v in extra.items() if _is_series_value(v)]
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
            and not _is_series_value(displaced)
            and attribute not in self._static_behind_series
        ):
            self._static_behind_series[attribute] = displaced

    def _clear_field(self, attribute: str) -> None:
        """Unset the field and discard any scalar remembered behind its series."""
        self._static_behind_series.pop(attribute, None)
        self._write_field(attribute, None)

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

    def expanded_output_fields(self, component: ComponentModel) -> list[str]:
        """The solved outputs ``component`` holds that ``parameter_types`` cannot name.

        Read off the component because the set is per instance, not per type.
        """
        if self.expanded_output_pattern is None:
            return []
        matches = re.compile(self.expanded_output_pattern).match
        return [name for name in component.to_wire() if matches(name)]

    @property
    def series_fields(self) -> frozenset[str]:
        """The *input* attributes that may carry a per-timestep series — the
        import capability — derived from the parameter types that support a
        series and are not solver outputs."""
        return frozenset(
            pt.name for pt in self.parameter_types if pt.supports_series and not pt.is_output_field
        )


ComponentModelType = TypeVar("ComponentModelType", bound=ComponentModel)


def component_type_name(component_class: type[ComponentModel]) -> str:
    """The ``component_type`` a component class declares as its field default."""
    _require_component_class(component_class)
    field = component_class.model_fields.get("component_type")
    default = None if field is None else field.default
    if not isinstance(default, str) or not default:
        raise TypeError(
            f"{component_class.__name__} declares no component_type default, "
            "so it cannot name a component type"
        )
    return default


def _require_component_class(component_class: type[ComponentModel]) -> None:
    if not (isinstance(component_class, type) and issubclass(component_class, ComponentModel)):
        raise TypeError(
            f"component class must be a ComponentModel subclass, not {component_class!r}"
        )
