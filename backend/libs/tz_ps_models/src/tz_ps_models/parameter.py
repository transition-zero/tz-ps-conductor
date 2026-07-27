from __future__ import annotations

from enum import StrEnum
from typing import TYPE_CHECKING

from pydantic import Field

from tz_ps_models.types import NamedModel

if TYPE_CHECKING:
    from tz_ps_models.framework import Framework


class ValueType(StrEnum):
    """Enum defining possible value types for a parameter type

    This needs to be aligned with the MetadataValue in ComponentModel.
    No current support for series of values.
    """

    BOOL = "bool"
    INT = "int"
    FLOAT = "float"
    STRING = "string"


class ParameterType(NamedModel):
    """a parameter type within a Framework"""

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
