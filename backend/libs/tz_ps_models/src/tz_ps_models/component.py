from __future__ import annotations

from typing import TYPE_CHECKING, Any, ClassVar, NamedTuple, TypeAlias

from pydantic import ConfigDict, Field, field_serializer, model_validator

from tz_ps_models.parameter import ParameterType
from tz_ps_models.types import NamedModel

if TYPE_CHECKING:
    from tz_ps_models.framework import Framework

# bool must come before float: in Python bool is a subclass of int, and Pydantic
# would otherwise coerce True/False to 1.0/0.0 if float were matched first.
# likewise int must come before float, for the same reason.
MetadataValue: TypeAlias = bool | int | float | str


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

    @property
    def component_key(self) -> ComponentKey:
        """The identity a Network enforces uniqueness on. One definition so the
        incremental-add guard and the bulk-load validator can never disagree."""
        return ComponentKey(name=self.name, component_type=self.component_type)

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
        return {k: v for k, v in unfiltered.items() if v is not None}

    def to_wire(self) -> dict[str, Any]:
        """Sparse wire body: explicitly set fields plus the identity fields.

        ``exclude_unset`` keeps unset attributes off the wire so registry
        defaults are never materialised, and ``exclude_none`` treats a
        field explicitly set to ``None`` as omitted — write bodies have no
        nullable fields, so ``None`` can only mean "not set". ``name`` and
        ``component_type`` are always included because every write body
        requires them.
        """
        data: dict[str, Any] = self.model_dump(exclude_unset=True, exclude_none=True)
        data["name"] = self.name
        data["component_type"] = self.component_type
        return data

    @model_validator(mode="before")
    @classmethod
    def _validate_metadata(cls, value: Any) -> Any:
        if isinstance(value, dict):
            for k, v in value.items():
                if k in ["name", "component_type"]:
                    continue
                if v is not None and not cls.is_metadata_value(v):
                    raise ValueError(
                        f"Value for {k} is not of a currently supported metadata type ({type(v)})."
                    )
        return value

    @classmethod
    def is_metadata_value(cls, value: Any) -> bool:
        """Check if a value is valid for this model."""
        return isinstance(value, (bool, int, float, str))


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
