# GENERATED FILE -- DO NOT EDIT.
# Projected from the component registry by backend/ci_scripts/generate_pydantic_models.py.
# Registry source: PyPSA/PyPSA v1.4.0
# Registry hash: sha256:2a11d2c3e51cf133fe97edc4911ee16524352ade514fc0dcf04575d87d018675
# Regenerate with `make models`; CI runs `make models-check`.

"""LineType component model (input fields only)."""

from typing import ClassVar, Literal

from pydantic import ConfigDict, Field
from tz_ps_models import ComponentModel


class LineType(ComponentModel):
    """LineType write model; exact validation happens server-side against the registry."""

    model_config = ConfigDict(extra="forbid", validate_assignment=True)

    url_token: ClassVar[str] = "line_types"

    name: str = Field(
        description="Unique name",
    )
    component_type: Literal["LineType"] = "LineType"
    f_nom: float | None = Field(
        default=None,
        description="Nominal frequency",
        json_schema_extra={"registry_default": 50.0},
    )
    r_per_length: float | None = Field(
        default=None,
        description="Series resistance per length",
        json_schema_extra={"registry_default": 0.0},
    )
    x_per_length: float | None = Field(
        default=None,
        description="Series reactance per length",
        json_schema_extra={"registry_default": 0.0},
    )
    c_per_length: float | None = Field(
        default=None,
        description="Shunt capacitance per length",
        json_schema_extra={"registry_default": 0.0},
    )
    i_nom: float | None = Field(
        default=None,
        description="Nominal current",
        json_schema_extra={"registry_default": 0.0},
    )
    mounting: str | None = Field(
        default=None,
        description='Can be "ol" for overhead line or "cs" for cable',
        json_schema_extra={"registry_default": "ol"},
    )
    cross_section: float | None = Field(
        default=None,
        description="Wire cross-section",
        json_schema_extra={"registry_default": 0.0},
    )
    references: str | None = Field(
        default=None,
        description="References for electrical parameters",
    )
