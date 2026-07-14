from collections.abc import Callable
from typing import Any, NamedTuple, TypeAlias

from pydantic import Field

from tz_ps_dw_models.types import NamedModel

# bool must come before float: in Python bool is a subclass of int, and Pydantic
# would otherwise coerce True/False to 1.0/0.0 if float were matched first.
MetadataValue: TypeAlias = bool | float | str


class ComponentKey(NamedTuple):
    """The identity key for a component within a Network: (name, component_type).

    Used to enforce uniqueness and as the dict key in the Network's internal
    store. A NamedTuple so it is hashable, immutable, and unpackable.
    """

    name: str
    component_type: str


class ComponentModel(NamedModel):
    """Base class for the generated component models.

    ``extra="forbid"`` makes attribute typos fail client-side, exactly
    where the server's 422 would. Registry defaults are documentation
    (``json_schema_extra``), never Pydantic defaults — an unset field is
    absent, and the registry default is applied downstream when a run is
    prepared. :meth:`to_wire` produces the matching sparse body.
    """

    # Declared here so to_wire can rely on them; every generated subclass
    # redeclares name with its registry metadata and narrows component_type
    # to its Literal token.
    component_type: str
    metadata: dict[str, MetadataValue] = Field(default_factory=dict)

    @property
    def component_key(self) -> ComponentKey:
        """The identity a Network enforces uniqueness on. One definition so the
        incremental-add guard and the bulk-load validator can never disagree."""
        return ComponentKey(name=self.name, component_type=self.component_type)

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


ComponentFactory: TypeAlias = Callable[[dict[str, Any]], ComponentModel]
