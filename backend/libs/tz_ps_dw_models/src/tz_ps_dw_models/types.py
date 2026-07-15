"""Hand-written value types shared by the generated component models."""

from typing import Literal, TypeAlias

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
