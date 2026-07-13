"""Hand-written value types shared by the generated component models."""

from typing import Any, Literal, TypeAlias

from pydantic import BaseModel, ConfigDict, field_validator

ExtendedFloat: TypeAlias = float | Literal["Infinity", "-Infinity", "NaN"]
"""A numeric field that can also carry an unbounded or unset sentinel.

A plain number is a concrete value; the strings "Infinity" / "-Infinity"
express an unbounded upper/lower limit, and "NaN" expresses "unset".
Mirrors the ``ExtendedFloat`` schema in ``contracts/openapi/components.gen.yaml``.
"""


class NamedModel(BaseModel):
    """Base class for all models which have a name.

    Validates the name and rejects empty names, whitespace only or names
    with leading or trailing whitespace.
    """

    model_config = ConfigDict(extra="forbid", validate_assignment=True)

    name: str

    @field_validator("name")
    @classmethod
    def validate_name(cls, name: str) -> str:
        if name == "" or name.strip() != name:
            if name.strip() == "":
                raise ValueError("name must be non-empty")
            raise ValueError(f"name {name!r} has leading/trailing whitespace")
        return name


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
