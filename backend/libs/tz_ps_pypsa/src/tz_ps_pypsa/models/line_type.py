# GENERATED FILE -- DO NOT EDIT.
# Projected from the component registry by backend/ci_scripts/generate_pydantic_models.py.
# Registry source: PyPSA/PyPSA v1.2.4
# Registry hash: sha256:6179e6b8ef73c78cae7b368c1fd03fd5c16235afd53e008c41f952fff5720c55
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
