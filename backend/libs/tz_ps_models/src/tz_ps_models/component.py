from __future__ import annotations

import math
import re
from collections.abc import Callable, Mapping
from enum import StrEnum
from typing import (
    TYPE_CHECKING,
    Annotated,
    Any,
    ClassVar,
    NamedTuple,
    NoReturn,
    TypeAlias,
    TypeGuard,
    TypeVar,
    cast,
)

import numpy as np
from pydantic import (
    BaseModel,
    ConfigDict,
    Field,
    PrivateAttr,
    SerializationInfo,
    SerializerFunctionWrapHandler,
    ValidationError,
    ValidationInfo,
    WrapSerializer,
    field_serializer,
    field_validator,
    model_serializer,
    model_validator,
)
from pydantic.fields import FieldInfo
from pydantic_core import InitErrorDetails

from tz_ps_models.attribute_names import MemberName
from tz_ps_models.dimensions import find_declared_member_name
from tz_ps_models.effective_values import find_effective_value
from tz_ps_models.errors import (
    AttachedComponentRenameError,
    AttributeCollisionError,
    AttributeFailure,
    ValueShapeError,
)
from tz_ps_models.float_array import (
    FloatArray,
    is_same_value,
    normalise_metadata_value,
    serialize_json_number,
    serialize_json_numbers,
    set_arrays_read_only,
    set_non_finite_spellings,
)
from tz_ps_models.parameter import (
    FieldReference,
    Parameter,
    ParameterType,
    ReferenceKind,
    SeriesSupport,
    ValueKind,
)
from tz_ps_models.types import NamedModel, StorableText
from tz_ps_models.values import (
    MetadataValue,
    is_curve_value,
    is_metadata_value,
    is_series_value,
    normalise_curve,
    normalise_series,
    validate_storable_metadata,
    validate_written_breakpoints,
)

if TYPE_CHECKING:
    from tz_ps_models.framework import Framework

# Declared fields that are not component attributes: two identify the component,
# and `unmapped` holds a mapping rather than one attribute's value.
NOT_ATTRIBUTES = ("name", "component_type", "unmapped")

# A document's attribute names are caller data, and a framework's types live for the
# process, so each type's memo of found parameter types stops growing at this size.
MEMOISED_NAME_LIMIT = 1024

ComponentChangeMark: TypeAlias = tuple[Any, ...]
"""What ``ComponentModel.build_change_mark`` answers: a value that differs when a
component's data differs."""

_NOT_A_NUMBER = object()
"""Stands in the mark for NaN, which is not equal to itself."""

_DELETED = object()
"""Stands in the mark for a declared field whose value was deleted."""


def _as_float(value: object) -> float | None:
    """Only a number is a value in force: text, a bool or ``component_type`` is not."""
    if isinstance(value, bool) or not isinstance(value, (int, float)):
        return None
    return float(value)


def _is_held_array(value: object) -> TypeGuard[FloatArray]:
    return isinstance(value, np.ndarray) and value.dtype == np.float64 and not value.flags.writeable


def _find_attribute_error(
    validate: Callable[[str, Any], object], attribute: str, value: Any
) -> InitErrorDetails | None:
    try:
        validate(attribute, value)
    except ValueError as refused:
        return InitErrorDetails(
            type="value_error", loc=(attribute,), input=value, ctx={"error": refused}
        )
    return None


def _list_written_attributes(value: dict[str, Any], assigned: str | None) -> list[tuple[str, Any]]:
    # On validated assignment (``assigned`` set) only the assigned
    # attribute is new: ``__setattr__`` already rejected a series on a
    # non-capable attribute, so re-check just that field's type here. On
    # construction (``assigned is None``) every attribute is new, so check
    # all. This deliberately does not re-scan pre-existing stored series: a
    # generic component can legitimately hold a series on an attribute its own
    # ``series_fields`` does not list (it was validated when the series was
    # written), and re-scanning would reject a later static mutation.
    if assigned is None:
        written = list(value.items())
    else:
        written = [(assigned, value[assigned])] if assigned in value else []
    return [
        (attribute, held)
        for attribute, held in written
        if attribute not in NOT_ATTRIBUTES and held is not None
    ]


def _serialize_extra_value(
    value: Any, handler: SerializerFunctionWrapHandler, info: SerializationInfo
) -> Any:
    if isinstance(value, np.ndarray):
        return serialize_json_numbers(value)
    return handler(serialize_json_number(value))


_ExtraValue = Annotated[Any, WrapSerializer(_serialize_extra_value, when_used="json")]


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

    if not TYPE_CHECKING:
        # A type checker would read it as a field the constructor requires.
        __pydantic_extra__: dict[str, _ExtraValue]

    component_type: StorableText

    unmapped: dict[str, MetadataValue] = Field(default_factory=dict)
    """Values the framework declares nothing about, carried verbatim.

    A file may hold columns its framework has no attribute for - a fork adding its
    own inputs, or a newer version. A generated model forbids attributes outside its
    registry, which is what makes an undeclared one a 422 on the write path, so these
    cannot be loose attributes without giving that up. A declared field on this base
    is carried by a generated subclass regardless, so the component keeps its type.

    Deliberately unvalidated and untyped beyond the scalar kinds and storable text:
    nothing here is declared anywhere, so there is nothing to check it against.
    """

    @field_validator("unmapped")
    @classmethod
    def _validate_unmapped(cls, unmapped: dict[str, MetadataValue]) -> dict[str, MetadataValue]:
        for name, value in unmapped.items():
            validate_storable_metadata(name, value)
        return {name: normalise_metadata_value(value) for name, value in unmapped.items()}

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

    has_curve_reach_rule: ClassVar[bool] = False
    """Whether the last breakpoint of a curve in ``curve_scaled_by`` must be 1 or more."""

    curve_capacity_switches: ClassVar[Mapping[str, str]] = {}
    """For each capacity in ``curve_scaled_by``, the yes/no attribute that leaves it to the
    solve, which a curve scaled by it does not allow."""

    capacities: ClassVar[frozenset[str]] = frozenset()
    """Attributes that state a capacity or a bound on one, which a person is likely
    mistyping when one is below zero. Empty on the framework-neutral base; a
    framework's generated models override it."""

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

    @classmethod
    def can_hold_attribute(cls, name: str) -> bool:
        """A subclass whose attributes cannot be enumerated overrides this, as
        ``can_hold_series`` is overridden. A model declaring no attribute is generic
        and holds any name that is not one of ``NOT_ATTRIBUTES`` and does not start with
        an underscore, which pydantic keeps as a private attribute outside the dump.
        """
        declared = set(cls.model_fields) - set(NOT_ATTRIBUTES)
        if not declared:
            return name not in NOT_ATTRIBUTES and not name.startswith("_")
        return name in declared

    _explicit_parameters: dict[str, Parameter] = PrivateAttr(default_factory=dict)
    """Parameters kept as explicit ``Parameter`` objects, keyed by attribute.

    A series is encoded in its component field instead, and projected back into a
    ``Parameter`` on read."""

    _is_attached: bool = PrivateAttr(default=False)
    """Set while a ``NetworkModel`` holds the component under its key, which a new
    ``name`` would leave stale."""

    _series_names: frozenset[str] | None = PrivateAttr(default=None)
    """What ``_series_field_names`` last answered, or None where it must work the answer out
    again. Every write that could change the answer clears this; nothing keeps it up to
    date, so a new write path must clear it too."""

    def model_copy(self, *, update: Mapping[str, Any] | None = None, deep: bool = False) -> Any:
        """A copy with its own parameter stores.

        Pydantic copies a private attribute by reference, so without this a copy
        shares the original's parameters and writing to either changes both -
        and ``model_copy(update=...)`` is how this project updates a frozen
        model, so that is the path most likely to hit it.
        """
        copied = super().model_copy(deep=deep)
        copied._explicit_parameters = dict(self._explicit_parameters)
        copied._is_attached = False
        # The update is applied by assignment rather than handed to pydantic:
        # __setattr__ is where an attribute's guards and its slot bookkeeping
        # live, and an update that skipped them could leave the copy holding two
        # parameters of one identity - saved, and then unloadable.
        for attribute, value in (update or {}).items():
            setattr(copied, attribute, value)
        return copied

    def __deepcopy__(self, memo: dict[int, Any] | None = None) -> Any:
        copied = super().__deepcopy__(memo)
        copied._is_attached = False
        copied._set_held_arrays_read_only()
        return copied

    def __delattr__(self, name: str) -> None:
        self._series_names = None
        super().__delattr__(name)

    def __setstate__(self, state: dict[Any, Any]) -> None:
        super().__setstate__(state)
        # A state written before this field existed holds no answer for it, and pydantic
        # leaves such a private attribute unset, where every read of it then raises.
        self._series_names = None
        self._set_held_arrays_read_only()

    def _set_held_arrays_read_only(self) -> None:
        set_arrays_read_only(self.__dict__)
        set_arrays_read_only(self.__pydantic_extra__ or {})

    def __eq__(self, other: object) -> bool:
        """Two components are equal when they hold the same data.

        Pydantic's own equality compares every private attribute, and
        ``_explicit_parameters`` is the only one that carries data.
        """
        if not isinstance(other, ComponentModel):
            return NotImplemented
        return (
            type(self) is type(other)
            and is_same_value(self.__dict__, other.__dict__)
            and is_same_value(self.__pydantic_extra__ or {}, other.__pydantic_extra__ or {})
            and self._explicit_parameters == other._explicit_parameters
        )

    def build_change_mark(self) -> ComponentChangeMark:
        """A small value that differs whenever the data ``__eq__`` compares differs, for a
        caller that must notice an edit without holding a copy of the component.

        Each series enters the mark as the identity of its array, never as its numbers: a
        network read without its series' values holds a stand-in that would expand to the
        series' full length. A held array is read-only, so a changed series is always
        another array; an array replaced by an equal one is the one change this reports
        that ``__eq__`` would not.
        """
        return (
            type(self),
            self._build_set_fields_mark(),
            _build_mapping_mark(self.__pydantic_extra__ or {}),
            _build_mapping_mark(self._explicit_parameters),
        )

    def _build_set_fields_mark(self) -> tuple[Any, ...]:
        # Only the fields that were set, because a type declares about fifty and a component
        # holds a handful: an unset field holds the class's own default, and every write
        # path sets the field it writes. ``unmapped`` always, because it is the one field
        # whose value a caller changes in place rather than by assignment.
        held = self.__dict__
        fields = type(self).model_fields
        set_fields = {*self.__pydantic_fields_set__, "unmapped"} & fields.keys()
        # `del` on a declared field leaves its name in the set and takes its value out of
        # __dict__, so a mark that read the value would raise rather than change.
        # The names of the fields that are gone, because `del` on a field that was never set
        # leaves its name out of the set above, and ``__eq__`` reads the fields a component
        # holds rather than the set. By name rather than by count, because a cached property
        # writes ``__dict__`` too and would fill the slot a deletion left.
        return (
            tuple(sorted(fields.keys() - held.keys())),
            *(
                (name, _build_value_mark(held[name]) if name in held else _DELETED)
                for name in sorted(set_fields)
                if name not in held or not _is_the_field_default(fields[name], held[name])
            ),
        )

    @model_serializer(mode="wrap")
    def _serialize_non_finite_numbers(
        self, handler: SerializerFunctionWrapHandler, info: SerializationInfo
    ) -> dict[str, Any]:
        dumped: dict[str, Any] = handler(self)
        if info.mode_is_json():
            set_non_finite_spellings(dumped, self.__dict__)
            if isinstance(dumped.get("unmapped"), dict):
                set_non_finite_spellings(dumped["unmapped"], self.unmapped)
        return dumped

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
        # Everything else here is bookkeeping, and all of it but the cache clear below
        # happens *after* the write: pydantic validates during the write, so doing it
        # first would let a rejected assignment take the attribute's previous value with
        # it.
        if name.startswith("_"):
            super().__setattr__(name, value)
            return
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
                raise ValueShapeError(
                    f"attribute {name!r} is not series-capable for this component",
                    (AttributeFailure(name, "is not series-capable for this component"),),
                )
            self._store_series(name, normalise_series(value))
            self._release_explicit_slot(name)
            return

        if name == "name" and self._is_attached:
            raise AttachedComponentRenameError(
                f"{self.component_type} {self.name!r} is held by a network under its name; "
                "rename it through the network, which also rewrites what names it"
            )
        # Assignment is the other write path into an attribute, and without this
        # a second spelling is accepted here, saved, and refused only on reload.
        if name not in ("name", "component_type"):
            self._validate_attribute_spelling(name)
        if self._is_an_attribute_name(name) and name not in type(self).model_fields:
            value = normalise_metadata_value(value)
        # Before the write, which is the one piece of bookkeeping that cannot wait: a
        # validator can remove the attribute and then refuse the value, as
        # ``Link._validate_each_port_attribute`` does, which leaves a cleared cache right
        # and a kept one naming an attribute the component no longer holds.
        self._series_names = None
        super().__setattr__(name, value)
        self._release_explicit_slot(name)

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
        written = [
            (attribute, value)
            for attribute, value in data.items()
            if isinstance(attribute, str)
            and is_curve_value(value)
            and cls.can_hold_curve(attribute)
        ]
        cls._validate_each_attribute(validate_written_breakpoints, written)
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
        candidates = [*held, *((k, v) for k, v in extra.items() if k not in NOT_ATTRIBUTES)]
        return [(name, v) for name, v in candidates if is_curve_value(v)]

    @model_validator(mode="after")
    def _normalise_written_series(self, info: ValidationInfo) -> ComponentModel:
        # Construction only: assignment and set_parameter store a series directly, and
        # an empty series means "no series", so it clears the field.
        if info.field_name is not None:
            return self
        for attribute in self._list_set_fields():
            value = getattr(self, attribute, None)
            if is_series_value(value):
                self._store_series(
                    attribute, value if _is_held_array(value) else normalise_series(value)
                )
        for attribute, value in list((self.__pydantic_extra__ or {}).items()):
            self._normalise_written_extra(attribute, value)
        return self

    def _normalise_written_extra(self, attribute: str, value: Any) -> None:
        # Pydantic does not validate an extra, so this is the caller's own object.
        if is_series_value(value):
            self._store_series(attribute, normalise_series(value))
        elif attribute not in NOT_ATTRIBUTES and normalise_metadata_value(value) is not value:
            self._write_field(attribute, normalise_metadata_value(value))

    @property
    def metadata(self) -> dict[str, MetadataValue]:
        # `unmapped` is excluded with the identity fields: metadata is a flat mapping
        # of attribute to scalar, and nesting a dict inside it would break every
        # consumer that reads a value straight out of it.
        model_fields = {
            f: getattr(self, f) for f in self.model_fields_set if f not in NOT_ATTRIBUTES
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
        data: dict[str, Any] = self.model_dump(
            mode="json",
            exclude_unset=True,
            exclude_none=True,
            exclude=set(self._series_field_names()),
        )
        data.update(self._serialize_curves())
        data["name"] = self.name
        data["component_type"] = self.component_type
        # An empty `unmapped` is left out: the write path refuses this field, so
        # emitting it would make a body that was just read back a 422 when sent.
        if not data.get("unmapped"):
            data.pop("unmapped", None)
        return data

    def serialize_stored_body(self, mode: str = "python") -> dict[str, Any]:
        """The component's serialized body for a network dump.

        Every non-None field except series-valued ones: a series travels in the
        network-level parameters list (see ``serialize_parameters``), never in a
        component body, so it is not emitted twice.

        Keys are sorted, because an extra field keeps the order it was assigned
        in and two components holding the same values have to serialize to the
        same bytes.
        """
        dumped = self.model_dump(
            mode=mode, exclude_none=True, exclude=set(self._series_field_names())
        )
        stored = {k: dumped[k] for k in sorted(dumped)}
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
        if info.field_name is None:
            cls._validate_one_spelling_each(value)
        written = _list_written_attributes(value, info.field_name)
        cls._validate_each_attribute(cls._validate_written_value, written)
        return value

    @classmethod
    def _validate_one_spelling_each(cls, value: dict[str, Any]) -> None:
        # Construction is the third write path. Two spellings given together
        # would both be stored, and the component saves and then cannot be
        # loaded, so they are refused here rather than on the way back.
        lowered = sorted(
            attribute.lower() for attribute in value if attribute not in NOT_ATTRIBUTES
        )
        repeated = {spelling for spelling in lowered if lowered.count(spelling) > 1}
        if repeated:
            raise ValueError(
                f"attributes {', '.join(sorted(repeated))} are given more than once, "
                f"differing only by case, so the two would each hold half the data."
            )

    @classmethod
    def _validate_written_value(cls, attribute: str, value: Any) -> None:
        validate_storable_metadata(attribute, value)
        cls._validate_attribute_value(attribute, value)

    @classmethod
    def _validate_each_attribute(
        cls, validate: Callable[[str, Any], object], written: list[tuple[str, Any]]
    ) -> None:
        errors = [
            error
            for attribute, value in written
            if (error := _find_attribute_error(validate, attribute, value)) is not None
        ]
        if errors:
            cls._raise_attribute_errors(errors)

    @classmethod
    def _raise_attribute_errors(cls, errors: list[InitErrorDetails]) -> NoReturn:
        """A model validator's own raise reports no field, so each error carries
        its attribute as ``loc``."""
        raise ValidationError.from_exception_data(cls.__name__, errors)

    @classmethod
    def _validate_attribute_value(cls, attribute: str, value: Any) -> None:
        if is_curve_value(value):
            if not cls.can_hold_curve(attribute):
                raise ValueError(f"attribute {attribute!r} is not curve-capable for this component")
        elif is_series_value(value):
            # A series is only valid on a series-capable attribute.
            if not cls.can_hold_series(attribute):
                raise ValueError(
                    f"attribute {attribute!r} is not series-capable for this component"
                )
        elif not cls.is_metadata_value(value):
            raise ValueError(
                f"Value for {attribute} is not of a currently supported metadata type "
                f"({type(value)})."
            )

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
            # The component field is the other half of this slot: empty it.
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
        return Parameter.model_construct(attribute=attribute, values=value)

    def find_value(
        self, attribute: str, coordinates: Mapping[str, str] | None = None
    ) -> float | FloatArray | None:
        """The value in force for an attribute: series if present, else static.

        With ``coordinates``, the member whose every coordinate is one of them is read
        before the attribute's own value. A component cannot reach its network, so this
        checks no label and refuses no read: a result read with no coordinate finds
        nothing, where ``find_effective_value`` given the network's dimensions raises.

        Returns the attached series when there is one, else the static scalar,
        else ``None``. The registry default is not materialised: a missing static
        value stays ``None``.

        A constant is consulted, and reads as its single value.

        A curve reads as ``None``. It has no value in force: which value applies
        depends on a quantity the solver chooses. Returning its y values here
        would hand back an array no different in shape from a series. Read it
        with ``find_parameter`` instead.
        """
        if coordinates:
            return find_effective_value(self, attribute, coordinates, coordinates)
        parameter = self.find_parameter(attribute)
        if parameter is not None:
            if parameter.value_kind is ValueKind.CURVE:
                return None
            if parameter.value_kind is ValueKind.CONSTANT:
                return float(parameter.values[0])
            return parameter.values
        return _as_float(getattr(self, attribute, None))

    def find_metadata_value(self, attribute: str) -> MetadataValue | None:
        """The value ``metadata`` holds for one attribute, without building that mapping.

        A field the component never wrote holds no value, whatever default its class
        declares, so a caller must not read one with ``getattr``.
        """
        extra = self.__pydantic_extra__
        if extra is not None and attribute in extra:
            held = extra[attribute]
        elif attribute in self.model_fields_set and attribute not in NOT_ATTRIBUTES:
            held = getattr(self, attribute, None)
        else:
            return None
        return None if held is None or is_series_value(held) else cast("MetadataValue", held)

    def _serialize_curves(self) -> dict[str, dict[float, float]]:
        """A curve is written in the component body and has no other wire home, so
        it has to come back in one: a body read back must be a body that can be
        sent again.
        """
        return {
            attribute: serialize_curve(parameter)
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
        return [name for name in dict.fromkeys(held) if name not in NOT_ATTRIBUTES]

    def list_held_attributes(self) -> list[str]:
        """Each attribute the component holds a value of any type for, a column kept in
        ``unmapped`` included, but not one that holds a series."""
        body = self.serialize_stored_body()
        held = {attribute for attribute in body if attribute not in NOT_ATTRIBUTES}
        held |= set(body.get("unmapped") or {})
        held |= {
            parameter.attribute
            for parameter in self.parameters
            if parameter.value_kind is not ValueKind.SERIES
        }
        return sorted(held)

    def remove_parameter(self, attribute: str) -> Parameter | None:
        """Remove and return a parameter, or None if there is none.

        Also removes a constant, and leaves the attribute unset whichever kind it
        held: one attribute holds one value, so there is nothing behind the removed
        one to fall back to.
        """
        removed = self._explicit_parameters.pop(attribute, None)
        if removed is None:
            removed = self.find_parameter(attribute)
        if removed is None:
            return None
        self._write_field(attribute, None)
        return removed

    def drop_outputs(self, component_type: ComponentType) -> None:
        self._drop_output_parameters(component_type)
        self._drop_output_extras(component_type)

    def _drop_output_parameters(self, component_type: ComponentType) -> None:
        for parameter in self.parameters:
            if component_type.is_output_attribute(parameter.attribute):
                self.remove_parameter(parameter.attribute)

    def _drop_output_extras(self, component_type: ComponentType) -> None:
        """A generated class forbids an extra, so only a generic component holds an
        output here that ``remove_parameter`` cannot see."""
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
            Parameter.model_construct(attribute=attribute, values=getattr(self, attribute))
            for attribute in self._series_field_names()
        ]
        projected += self._explicit_parameters.values()
        return tuple(sorted(projected, key=lambda p: p.attribute))

    @property
    def has_parameters(self) -> bool:
        """Whether any parameter is attached, in either store."""
        return bool(self._series_field_names()) or bool(self._explicit_parameters)

    def serialize_parameters(self, mode: str = "python") -> list[dict[str, Any]]:
        """Each attached parameter as a wire dict, in attribute order.

        No component identity: the network adds ``component_type`` /
        ``component_name`` when it assembles the network-level parameters list.
        """
        return [parameter.model_dump(mode=mode) for parameter in self.parameters]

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
        values = body.get("values")
        if values is None or (is_series_value(values) and len(values) == 0):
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

    def list_series_attributes(self) -> list[str]:
        """Every attribute whose value in force is a per-timestep series."""
        return list(self._series_field_names())

    def _series_field_names(self) -> frozenset[str]:
        """The attributes whose current value is a series."""
        if self._series_names is None:
            self._series_names = self._build_series_field_names()
        return self._series_names

    def _build_series_field_names(self) -> frozenset[str]:
        names = [f for f in self._list_set_fields() if is_series_value(getattr(self, f, None))]
        extra = self.__pydantic_extra__ or {}
        names += [k for k, v in extra.items() if is_series_value(v)]
        return frozenset(names)

    def _list_set_fields(self) -> list[str]:
        # An unset field holds its default, which is never a series. ``model_fields`` is
        # read once: it is a class property, so reading it inside the loop costs one call
        # for each field of each component.
        declared = type(self).model_fields
        return [f for f in self.__pydantic_fields_set__ if f in declared]

    def _store_series(self, attribute: str, values: FloatArray) -> None:
        # An empty series means "no series": clear the field.
        if values.size == 0:
            self._clear_field(attribute)
            return
        self._write_field(attribute, values)

    def _clear_field(self, attribute: str) -> None:
        self._write_field(attribute, None)

    @staticmethod
    def _is_an_attribute_name(name: str) -> bool:
        """A private attribute and the identity fields are not component
        attributes, and a private one holds a mapping of its own."""
        return not name.startswith("_") and name not in NOT_ATTRIBUTES

    def _write_field(self, attribute: str, value: Any) -> None:
        # Write straight into storage, bypassing the __setattr__ capability guard
        # and validation: the caller has already decided the value is legitimate,
        # and a direct write keeps a series the read-only array it was given even for
        # an extra (undeclared) attribute, which pydantic does not validate.
        # ``value`` None means "unset the field" (remove series / revert to no
        # scalar); a scalar reverts to a static; an array stores a series.
        self._series_names = None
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


class _HeldArray:
    """An array in a change mark, compared by identity.

    The array itself is held, not its ``id``: a mark that held the number alone would read
    as equal to the mark of a later array that the allocator put at the same address, and a
    save would then drop that series' change.
    """

    __slots__ = ("_values",)

    def __init__(self, values: np.ndarray[Any, Any]) -> None:
        self._values = values

    def __eq__(self, other: object) -> bool:
        return isinstance(other, _HeldArray) and other._values is self._values

    def __hash__(self) -> int:
        return id(self._values)


def _is_the_field_default(field: FieldInfo, value: Any) -> bool:
    """A field set to what it holds unset says nothing, and ``__eq__`` compares the values
    rather than which fields were set, so the mark reads them through ``__eq__``'s own
    comparison. A plain ``==`` would raise for a field whose default is an array."""
    if field.default_factory is not None:
        return False
    return is_same_value(field.get_default(), value)


def _build_mapping_mark(held: Mapping[str, Any]) -> tuple[tuple[str, Any], ...]:
    # Sorted, because a mapping's order says nothing: two components holding the same
    # values can have assigned them in either order.
    return tuple((name, _build_value_mark(held[name])) for name in sorted(held))


def _build_numbers_mark(values: np.ndarray[Any, Any]) -> tuple[Any, ...]:
    return tuple(_build_value_mark(number) for number in values.tolist())


def _build_value_mark(value: Any) -> Any:
    if isinstance(value, np.ndarray):
        return _HeldArray(value)
    if isinstance(value, Parameter):
        if value.value_kind is ValueKind.SERIES:
            # A series by the identity of its array alone: a network read without its series'
            # values holds a stand-in, which reading the numbers would expand to the series'
            # full length.
            return (
                value.attribute,
                value.value_kind,
                _build_value_mark(value.x_values),
                _build_value_mark(value.values),
            )
        # Every other parameter by its numbers, because a component built again from its
        # stored body holds the same curve or constant in new arrays, and a mark of their
        # identity would read it as changed.
        return (
            value.attribute,
            value.value_kind,
            _build_numbers_mark(value.x_values),
            _build_numbers_mark(value.values),
        )
    if isinstance(value, Mapping):
        return _build_mapping_mark(value)
    if isinstance(value, (list, tuple)):
        return tuple(_build_value_mark(item) for item in value)
    if isinstance(value, float) and math.isnan(value):
        return _NOT_A_NUMBER
    return value


def serialize_curve(parameter: Parameter) -> dict[float, float]:
    return dict(zip(parameter.x_values.tolist(), parameter.values.tolist(), strict=True))


class PortFamily(BaseModel):
    """Fields a type grows beyond those it declares, each described as ``base`` is.

    A member is a name ``pattern`` matches in full: Link's ``bus`` family grows ``bus2``
    and ``bus3`` from ``bus1``. An output family (``input`` false) is a solved flow.
    ``pattern`` must read the same in Python ``re`` and ECMAScript, so it ends with
    ``(?![\\s\\S])`` rather than ``$``, which Python lets match before a final newline.

    ``members`` says the same as ``pattern`` for a person, such as ``bus2, bus3, …``.
    A framework that gives none gets ``<name>…``.
    """

    model_config = ConfigDict(frozen=True, extra="forbid")

    name: str
    base: str
    input: bool
    pattern: str
    members: str = Field(default_factory=lambda data: f"{data['name']}…")
    references: FieldReference | None = None


class StandardType(BaseModel):
    """An entry of a framework's shipped catalogue for a type such as LineType, which an
    ``also_catalogue`` reference may name in place of a component."""

    model_config = ConfigDict(frozen=True, extra="forbid")

    name: str
    values: dict[str, MetadataValue]


class TypeGlyph(StrEnum):
    """A vocabulary every framework shares, because a client ships a drawing for each. A new
    framework uses the members there are, and ``GENERIC`` where none fits."""

    NODE = "node"
    LINE = "line"
    LINK = "link"
    TRANSFORMER = "transformer"
    GENERATOR = "generator"
    LOAD = "load"
    STORAGE_UNIT = "storage_unit"
    STORE = "store"
    CARRIER = "carrier"
    CONSTRAINT = "constraint"
    SHAPE = "shape"
    STANDARD_TYPE = "standard_type"
    SHUNT = "shunt"
    PROCESS = "process"
    TECHNOLOGY = "technology"
    GENERIC = "generic"


class TypeVisibility(StrEnum):
    """When a client lists a type before the reader asks for every type: ``always`` even at
    0, ``when_present`` while the network holds one, ``on_expand`` not at all. Once the
    reader asks, every type is listed, at 0 or not."""

    ALWAYS = "always"
    WHEN_PRESENT = "when_present"
    ON_EXPAND = "on_expand"


class TypeSection(StrEnum):
    """Shared by every framework, as ``TypeGlyph`` is, with ``OTHER`` where none fits."""

    NODES = "nodes"
    BRANCHES = "branches"
    SUPPLY_AND_DEMAND = "supply_and_demand"
    STORAGE = "storage"
    TECHNOLOGIES = "technologies"
    NETWORK = "network"
    OTHER = "other"


class ComponentTypeSection(BaseModel):
    """Every type a framework lists in one section carries the same rank."""

    model_config = ConfigDict(frozen=True, extra="forbid")

    slug: TypeSection
    rank: int = Field(description="Where the section sits among the sections; ascending")


_OTHER_SECTION = ComponentTypeSection(slug=TypeSection.OTHER, rank=0)


class ComponentTypeDisplay(BaseModel):
    model_config = ConfigDict(frozen=True, extra="forbid")

    glyph: TypeGlyph
    rank: int = Field(description="Where the type sits in a list; ascending")
    visibility: TypeVisibility
    section: ComponentTypeSection = Field(
        default=_OTHER_SECTION,
        description="A framework plug-in that names no section lists the type under other",
    )
    parent: str | None = Field(
        default=None,
        description="The url_token of the type this one is listed under, in the same section",
    )


# Rank 0 for every type keeps them in url_token order, because the client's sort is
# stable.
_UNDESCRIBED_DISPLAY = ComponentTypeDisplay(
    glyph=TypeGlyph.GENERIC,
    rank=0,
    visibility=TypeVisibility.ALWAYS,
)


class ComponentReferences(NamedTuple):
    """Where a walk over components of one type finds a reference to another component: the
    attributes the type declares, and whether a port family grows more."""

    declared: tuple[tuple[str, FieldReference], ...]
    has_grown_attributes: bool


class ComponentType(NamedModel):
    """a type of component within a Framework"""

    framework_name: str = Field(description="Name of the defining framework")

    @property
    def framework(self) -> Framework:
        """The Framework that the component is defined in"""
        from tz_ps_models.framework import Framework

        return Framework.get(self.framework_name)

    url_token: str = Field(description="The plural token a URL addresses the component type by")

    description: str = Field(default_factory=str, description="Description of the component type")

    parameter_types: tuple[ParameterType, ...] = Field(
        default=(),
        description="The parameter types this component type supports",
    )

    @field_serializer("parameter_types")
    def _serialize_parameter_types(self, data: tuple[ParameterType, ...]) -> list[dict[str, Any]]:
        return [pt.model_dump() for pt in data]

    port_families: tuple[PortFamily, ...] = Field(
        default=(), description="The families of fields that grow one member per port"
    )

    display: ComponentTypeDisplay = Field(
        default=_UNDESCRIBED_DISPLAY, description="How a client draws and lists the type"
    )

    has_resolved_attributes: bool = Field(
        default=False,
        description="Whether an attribute can read as something other than the component's "
        "own value or the declared default, such as one inherited from another component. A "
        "values query grouped by an attribute then reads it through the framework's "
        "``ValueLookup``, not from storage",
    )

    @model_validator(mode="after")
    def _validate_paired_inputs(self) -> ComponentType:
        inputs = {pt.name: pt for pt in self.parameter_types if not pt.is_output_field}
        for parameter_type in self.parameter_types:
            if parameter_type.paired_input is None:
                continue
            if not parameter_type.is_output_field:
                raise ValueError(
                    f"{parameter_type.name!r} is an input and cannot have a paired input"
                )
            paired = inputs.get(parameter_type.paired_input)
            if paired is None:
                raise ValueError(
                    f"{parameter_type.name!r} is paired with {parameter_type.paired_input!r}, "
                    f"which is not an input of {self.name!r}"
                )
            if paired.group != parameter_type.group:
                raise ValueError(
                    f"{parameter_type.name!r} is in group {parameter_type.group!r} but its "
                    f"paired input {paired.name!r} is in group {paired.group!r}"
                )
        return self

    def find_parameter_type(self, attribute: str) -> ParameterType | None:
        """The declared field named exactly ``attribute``, else the base field of the
        first family whose pattern matches it in full, else the field a member names, else
        None.

        A member is ``family[dimension=key]`` where the framework declares every dimension
        named. A port family of Calliope has that form too, so a name that holds any other
        word in the dimension's place is never a member: one a port family does not match
        stays undeclared, and so writable, whatever its base."""
        declared = self._parameter_types_by_name.get(attribute)
        if declared is not None:
            return declared
        family = self._find_family(attribute)
        if family is not None:
            return self._parameter_types_by_name.get(family.base)
        member = self._find_member_name(attribute)
        return None if member is None else self.find_parameter_type(member.family)

    def _find_member_name(self, attribute: str) -> MemberName | None:
        if "[" not in attribute:
            return None
        from tz_ps_models.framework import Framework

        if not Framework.is_registered(self.framework_name):
            return None
        return find_declared_member_name(attribute, self.framework.dimension_types)

    def find_reference(self, attribute: str) -> FieldReference | None:
        if attribute in self._parameter_types_by_name:
            return self._parameter_types_by_name[attribute].references
        family = self._find_family(attribute)
        return None if family is None else family.references

    def build_component_references(self) -> ComponentReferences:
        """Every attribute this type declares that can name a component, with its reference,
        and whether a port family grows such an attribute too.

        Reads the declaration ``find_reference`` reads, which is the last of a name declared
        more than once, and leaves out a name a component carries as its identity, which a
        component's metadata does not hold.
        """
        return ComponentReferences(
            tuple(
                (name, parameter_type.references)
                for name, parameter_type in self._parameter_types_by_name.items()
                if name not in NOT_ATTRIBUTES
                and parameter_type.references is not None
                and parameter_type.references.kind is ReferenceKind.COMPONENT
            ),
            any(
                family.references is not None and family.references.kind is ReferenceKind.COMPONENT
                for family in self.port_families
            ),
        )

    def is_output_attribute(self, attribute: str) -> bool:
        memo = self._parameter_type_memo
        try:
            found = memo[attribute]
        except KeyError:
            found = self.find_parameter_type(attribute)
            # Whether a name in brackets is a member depends on the framework registry,
            # which this memo is not keyed on, so a miss for one is asked again.
            is_settled = found is not None or "[" not in attribute
            if is_settled and len(memo) < MEMOISED_NAME_LIMIT:
                memo[attribute] = found
        return found is not None and found.is_output_field

    def _find_family(self, attribute: str) -> PortFamily | None:
        return next(
            (family for pattern, family in self._family_patterns if pattern.fullmatch(attribute)),
            None,
        )

    # Each index, and the memo of found parameter types, is kept beside the tuples it was
    # built from and rebuilt when a field no longer holds that tuple, so neither an assignment
    # nor model_copy(update=...), which copies __dict__, can answer from stale fields. Each
    # lives in __dict__ rather than a private attribute because pydantic's equality compares
    # private attributes but ignores __dict__ keys that are not fields.
    @property
    def _parameter_types_by_name(self) -> dict[str, ParameterType]:
        cached: tuple[tuple[ParameterType, ...], dict[str, ParameterType]] | None
        cached = self.__dict__.get("_parameter_index")
        if cached is None or cached[0] is not self.parameter_types:
            by_name = {
                parameter_type.name: parameter_type for parameter_type in self.parameter_types
            }
            cached = (self.parameter_types, by_name)
            self.__dict__["_parameter_index"] = cached
        return cached[1]

    @property
    def _family_patterns(self) -> tuple[tuple[re.Pattern[str], PortFamily], ...]:
        cached: tuple[tuple[PortFamily, ...], tuple[tuple[re.Pattern[str], PortFamily], ...]] | None
        cached = self.__dict__.get("_family_index")
        if cached is None or cached[0] is not self.port_families:
            patterns = tuple((re.compile(family.pattern), family) for family in self.port_families)
            cached = (self.port_families, patterns)
            self.__dict__["_family_index"] = cached
        return cached[1]

    @property
    def _parameter_type_memo(self) -> dict[str, ParameterType | None]:
        fields = (self.parameter_types, self.port_families)
        cached: tuple[tuple[object, object], dict[str, ParameterType | None]] | None
        cached = self.__dict__.get("_parameter_type_memo")
        if cached is None or cached[0][0] is not fields[0] or cached[0][1] is not fields[1]:
            cached = (fields, {})
            self.__dict__["_parameter_type_memo"] = cached
        return cached[1]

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
