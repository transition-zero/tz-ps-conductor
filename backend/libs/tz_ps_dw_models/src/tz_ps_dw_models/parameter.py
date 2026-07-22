from enum import StrEnum

from pydantic import Field

from tz_ps_dw_models import Framework, NamedModel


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
    def framework(self) -> Framework | None:
        """Returns the Framework associated with this ParameterType"""
        return (
            Framework.get(self.framework_name)
            if Framework.is_registered(self.framework_name)
            else None
        )

    value_type: ValueType = Field(description="Valid value type of the parameter type")

    display_name: str = Field(description="Friendly display name of the parameter type")

    description: str = Field(default_factory=str, description="Description of the parameter type")

    output_field: bool = Field(description="Is the field the result of solving the model")
