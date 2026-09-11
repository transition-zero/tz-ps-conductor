# GENERATED FILE -- DO NOT EDIT.
# Projected from the component registry by backend/ci_scripts/generate_pydantic_models.py.
# Registry source: PyPSA/PyPSA v1.3.0
# Registry hash: sha256:a5b713cf40e585be2f79b01427b6ca471eed4a394708dcc0f30e86e69c81d8bb
# Regenerate with `make models`; CI runs `make models-check`.

"""LineType component model (input fields only)."""

from typing import Literal

from pydantic import ConfigDict, Field
from tz_ps_models import ComponentModel


class LineType(ComponentModel):
    """LineType write model; exact validation happens server-side against the registry."""

    model_config = ConfigDict(extra="forbid", validate_assignment=True)

    name: str = Field(
        description="Unique name",
    )
    component_type: Literal["LineType"] = "LineType"
    f_nom: float | None = Field(
        default=None,
        description="Nominal frequency [Hz]",
        json_schema_extra={"registry_default": 50.0},
    )
    r_per_length: float | None = Field(
        default=None,
        description="Series resistance per length [Ohm per km]",
        json_schema_extra={"registry_default": 0.0},
    )
    x_per_length: float | None = Field(
        default=None,
        description="Series reactance per length [Ohm per km]",
        json_schema_extra={"registry_default": 0.0},
    )
    c_per_length: float | None = Field(
        default=None,
        description="Shunt capacitance per length [nF per km]",
        json_schema_extra={"registry_default": 0.0},
    )
    i_nom: float | None = Field(
        default=None,
        description="Nominal current [kA]",
        json_schema_extra={"registry_default": 0.0},
    )
    mounting: str | None = Field(
        default=None,
        description='Can be "ol" for overhead line or "cs" for cable',
        json_schema_extra={"registry_default": "ol"},
    )
    cross_section: float | None = Field(
        default=None,
        description="Wire cross-section [mm2]",
        json_schema_extra={"registry_default": 0.0},
    )
    references: str | None = Field(
        default=None,
        description="References for electrical parameters",
    )

    @classmethod
    def list_name(cls) -> str:
        return "line_types"
