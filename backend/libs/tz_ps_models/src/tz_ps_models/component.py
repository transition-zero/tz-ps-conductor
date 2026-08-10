from __future__ import annotations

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

from tz_ps_models.parameter import (
    CoordinatesInput,
    Parameter,
    ParameterType,
    ValueKind,
    _finite_or_sentinel,
    coordinates_key,
)
from tz_ps_models.types import ExtendedFloat, NamedModel

if TYPE_CHECKING:
    from tz_ps_models.framework import Framework

# bool must come before float: in Python bool is a subclass of int, and Pydantic
# would otherwise coerce True/False to 1.0/0.0 if float were matched first.
# likewise int must come before float, for the same reason.
MetadataValue: TypeAlias = bool | int | float | str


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

    series_fields: ClassVar[frozenset[str]] = frozenset()
    """Attributes that may carry a per-timestep series (as well as a static
    scalar). Empty on the framework-neutral base; a framework's generated models
    override it with the capable attributes for their type."""

    _static_behind_series: dict[str, MetadataValue] = PrivateAttr(default_factory=dict)
    """The scalar a field held before a series overwrote it, keyed by attribute.

    A series and a static scalar share one field slot, so attaching a series
    displaces any scalar there. Remembering it lets ``remove_series`` revert
    the field to that scalar (its default behaviour) instead of leaving it unset.
    Recorded once, when the first series overwrites a scalar."""

    _kept_whole: dict[tuple[str, str], Parameter] = PrivateAttr(default_factory=dict)
    """Parameters kept as objects, keyed by (attribute, coordinates_key).

    An attribute's field slot holds a bare tuple of values. That is enough for
    one plain series and nothing more: it has nowhere to record a kind or
    coordinates, and nowhere to put a second parameter for the same attribute.
    A parameter carrying coordinates, or one that is not a series, is kept whole
    here instead, so many can share one attribute.

    In the OSeMOSYS Atlantis model, technology CSP has one capacity factor per
    time slice - six series that would otherwise collide on one attribute. They
    are held here as six entries::

        ("capacityfactor", '{"region":"Atlantis_00A","timeslice":"ID"}')
        ("capacityfactor", '{"region":"Atlantis_00A","timeslice":"IN"}')
        ...four more, one per time slice

    Empty for every PyPSA component - none of their parameters carry coordinates
    - so the field-slot path below is unchanged for them."""

    @property
    def component_key(self) -> ComponentKey:
        """The identity a Network enforces uniqueness on. One definition so the
        incremental-add guard and the bulk-load validator can never disagree."""
        return ComponentKey(name=self.name, component_type=self.component_type)

    def __setattr__(self, name: str, value: Any) -> None:
        # Assigning a sequence to an attribute is setting a per-timestep series.
        # It must be series-capable (the component's own ``series_fields``). An
        # empty series means "no series", so it clears the field. Otherwise the
        # scalar the field held is remembered so remove_series can revert to it,
        # then the assignment proceeds through pydantic (validating the value).
        if _is_series_value(value):
            if name not in type(self).series_fields:
                raise ValueError(f"attribute {name!r} is not series-capable for this component")
            if len(value) == 0:
                self._clear_field(name)
                return
            self._remember_displaced_static(name)
        elif _is_series_value(getattr(self, name, None)):
            # Assigning a scalar directly over a live series makes the scalar
            # remembered behind that series obsolete: the new scalar is now the
            # field's static value, so a later remove_series must not revert to
            # the old one. Drop the stale remembered scalar.
            self._static_behind_series.pop(name, None)
        super().__setattr__(name, value)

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
        model_fields = {
            f: getattr(self, f)
            for f in self.model_fields_set
            if f not in ("name", "component_type")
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
        return data

    def wire_body(self) -> dict[str, Any]:
        """The component's serialized body for a network dump.

        Every non-None field except series-valued ones: a series travels in the
        network-level parameters list (see ``parameter_wire_bodies``), never in a
        component body, so it is not emitted twice.
        """
        return {
            k: v for k, v in self.model_dump(exclude_none=True).items() if not _is_series_value(v)
        }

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
        for k, v in items:
            if k in ("name", "component_type") or v is None:
                continue
            if _is_series_value(v):
                # A series is only valid on a series-capable attribute.
                if k not in cls.series_fields:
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

    # -- parameters (per-timestep series) -----------------------------------

    def set_parameter(
        self, parameter: Parameter, *, check_capability: bool = True
    ) -> Parameter | None:
        """Attach a series to its attribute, replacing any already there.

        Returns the displaced parameter, or None. The series is stored in the
        attribute's own field.

        ``check_capability`` rejects a series on an attribute this component's own
        ``series_fields`` does not list - the same local check ``__setattr__``
        applies to direct assignment. It is lowered when the caller has already
        resolved capability (framework-first on replacement) or trusts write-time
        validation (restore of a generic component whose ``series_fields`` may be
        empty even though the attribute was capable when written).
        """
        if check_capability and parameter.attribute not in type(self).series_fields:
            raise ValueError(
                f"attribute {parameter.attribute!r} is not series-capable for this component"
            )
        displaced = self._get(parameter.attribute, parameter.coordinates, parameter.value_kind)
        if self._needs_the_keyed_store(parameter):
            self._kept_whole[self._identity(parameter.attribute, parameter.coordinates)] = parameter
        else:
            self._store_series(parameter.attribute, parameter.values)
        return displaced

    def get_parameter(
        self, attribute: str, *, coordinates: CoordinatesInput = ()
    ) -> Parameter | None:
        """The parameter identified by (attribute, coordinates), or None.

        With no coordinates this is the attribute's own field slot - the
        uncoordinated series - which is what every PyPSA caller wants.
        """
        return self._get(attribute, coordinates, ValueKind.SERIES)

    # -- the two stores, resolved in one place ------------------------------
    # A parameter lives either in its attribute's own field slot (no
    # coordinates) or in ``_kept_whole`` (coordinates). Every read goes
    # through ``_get`` and every mutation through ``_identity``, so a member
    # added later cannot handle one store and silently miss the other.

    @staticmethod
    def _identity(attribute: str, coordinates: CoordinatesInput) -> tuple[str, str]:
        return (attribute, coordinates_key(coordinates))

    @staticmethod
    def _needs_the_keyed_store(parameter: Parameter) -> bool:
        """Whether this parameter cannot live in its attribute's field slot.

        The field slot holds a bare tuple of values, so it can only represent a
        plain series with no coordinates - anything else about the parameter
        would be lost on read-back. A parameter carrying coordinates, or one that
        is not a series, is kept whole in the keyed store instead.
        """
        return bool(parameter.coordinates) or parameter.value_kind is not ValueKind.SERIES

    def _get(
        self, attribute: str, coordinates: CoordinatesInput, value_kind: ValueKind
    ) -> Parameter | None:
        # value_kind has no default on purpose: a caller that forgets it would
        # silently get the field-slot path and miss anything in the keyed store.
        if coordinates or value_kind is not ValueKind.SERIES:
            return self._kept_whole.get(self._identity(attribute, coordinates))
        value = getattr(self, attribute, None)
        if not _is_series_value(value):
            return None
        return Parameter(attribute=attribute, values=tuple(value))

    def effective_value(self, attribute: str) -> ExtendedFloat | tuple[ExtendedFloat, ...] | None:
        """The value in force for an attribute: series if present, else static.

        Returns the attached series when there is one, else the static scalar,
        else ``None``. The registry default is not materialised: a missing static
        value stays ``None``.
        """
        parameter = self.get_parameter(attribute)
        if parameter is not None:
            return parameter.values
        return _as_extended_float(getattr(self, attribute, None))

    def remove_series(
        self,
        attribute: str,
        *,
        coordinates: CoordinatesInput = (),
        mode: SeriesRemoval = SeriesRemoval.REVERT_TO_STATIC,
    ) -> Parameter | None:
        """Remove and return the parameter identified by (attribute, coordinates).

        ``mode`` decides what the field becomes: ``REVERT_TO_STATIC`` (the
        default) restores the scalar the field held before the series (``None``
        if there was none); ``CLEAR`` leaves the field unset either way. It
        applies only when ``coordinates`` is empty: a coordinated parameter never
        occupied the field slot, so there is no scalar behind it to revert to.
        """
        if coordinates:
            return self._kept_whole.pop(self._identity(attribute, coordinates), None)
        displaced = self.get_parameter(attribute)
        if displaced is None:
            return None
        remembered = self._static_behind_series.pop(attribute, None)
        revert_to = remembered if mode is SeriesRemoval.REVERT_TO_STATIC else None
        self._write_field(attribute, revert_to)
        return displaced

    @property
    def parameters(self) -> tuple[Parameter, ...]:
        """This component's attached parameters, one per series-valued attribute.

        Both stores, ordered by (attribute, coordinates key) so the network's
        assembled list is deterministic.
        """
        projected: list[Parameter] = []
        for attribute in self._series_field_names():
            value = getattr(self, attribute, None)
            if not _is_series_value(value):
                continue
            projected.append(Parameter(attribute=attribute, values=tuple(value)))
        projected.extend(self._kept_whole.values())
        return tuple(sorted(projected, key=lambda p: (p.attribute, p.coordinates_key)))

    @property
    def has_parameters(self) -> bool:
        """Whether any series is attached."""
        return bool(self._series_field_names())

    def parameter_wire_bodies(self) -> list[dict[str, Any]]:
        """Each attached parameter as a wire dict, in attribute order.

        No component identity: the network adds ``component_type`` /
        ``component_name`` when it assembles the network-level parameters list.
        """
        return [parameter.model_dump() for parameter in self.parameters]

    def attach_from_wire(self, body: Mapping[str, Any]) -> None:
        """Reconstruct a parameter from its wire body and attach it (restore path).

        ``body`` is one serialized parameter with its component identity already
        stripped. Rejects a second parameter with the same identity - attribute
        *and* coordinates - which is a duplicate in the payload. Two parameters
        sharing an attribute but differing in coordinates are siblings, not
        duplicates: CSP's six Atlantis ``capacityfactor`` entries all name that
        attribute and must all be attached, whereas two entries both claiming
        time slice ``"ID"`` mean the payload is malformed. Trusts the write-time
        capability validation.
        """
        parameter = Parameter.model_validate(body)
        if self._get(parameter.attribute, parameter.coordinates, parameter.value_kind) is not None:
            raise ValueError(
                f"duplicate parameter for attribute {parameter.attribute!r} "
                f"with coordinates {dict(parameter.coordinates)} on "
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
        self._remember_displaced_static(attribute)
        self._write_field(attribute, tuple(values))

    def _remember_displaced_static(self, attribute: str) -> None:
        # Record the scalar a field holds the first time a series overwrites it, so
        # remove_series can revert to it. A series replacing a series (or a
        # second overwrite) must not disturb the remembered scalar.
        current = getattr(self, attribute, None)
        if (
            current is not None
            and not _is_series_value(current)
            and attribute not in self._static_behind_series
        ):
            self._static_behind_series[attribute] = current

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
