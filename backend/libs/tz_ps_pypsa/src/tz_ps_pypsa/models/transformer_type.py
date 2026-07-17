# GENERATED FILE -- DO NOT EDIT.
# Projected from the component registry by backend/ci_scripts/generate_pydantic_models.py.
# Registry source: PyPSA/PyPSA v1.2.4
# Registry hash: sha256:7b6b06d8bc228ae61fae81b952f3446b63c1ce4ffe09defed9657e058f2befb5
# Regenerate with `make models`; CI runs `make models-check`.

"""TransformerType component model (input fields only)."""

from typing import Literal

from pydantic import ConfigDict, Field
from tz_ps_dw_models import ComponentModel


class TransformerType(ComponentModel):
    """TransformerType write model; exact validation happens server-side against the registry."""

    model_config = ConfigDict(extra="forbid", validate_assignment=True)

    name: str = Field(
        description="Unique name",
    )
    component_type: Literal["TransformerType"] = "TransformerType"
    f_nom: float | None = Field(
        default=None,
        description="Nominal frequency [Hz]",
        json_schema_extra={"registry_default": 50.0},
    )
    s_nom: float | None = Field(
        default=None,
        description="Rated apparent power [MVA]",
        json_schema_extra={"registry_default": 0.0},
    )
    v_nom_0: float | None = Field(
        default=None,
        description="Nominal voltage on high voltage side [kV]",
        json_schema_extra={"registry_default": 0.0},
    )
    v_nom_1: float | None = Field(
        default=None,
        description="Nominal voltage on low voltage side [kV]",
        json_schema_extra={"registry_default": 0.0},
    )
    vsc: float | None = Field(
        default=None,
        description="Short circuit voltage [Percent]",
        json_schema_extra={"registry_default": 0.0},
    )
    vscr: float | None = Field(
        default=None,
        description="Real part of short circuit voltage [Percent]",
        json_schema_extra={"registry_default": 0.0},
    )
    pfe: float | None = Field(
        default=None,
        description="No load (open circuit) iron losses [kW]",
        json_schema_extra={"registry_default": 0.0},
    )
    i0: float | None = Field(
        default=None,
        description="No load (open circuit) current [Percent]",
        json_schema_extra={"registry_default": 0.0},
    )
    phase_shift: float | None = Field(
        default=None,
        description="Phase shift angle [Degrees]",
        json_schema_extra={"registry_default": 0.0},
    )
    tap_side: int | None = Field(
        default=None,
        description=(
            "Defines if tap changer is modelled at the primary 0 side (usually "
            "high-voltage) or the secondary 1 side (usually low voltage) (must be 0 "
            "or 1, defaults to 0)"
        ),
        json_schema_extra={"registry_default": 0},
    )
    tap_neutral: int | None = Field(
        default=None,
        description=(
            "Rated tap position, i.e. position at which the winding ratio corresponds "
            "to the ratio of the rated voltages"
        ),
        json_schema_extra={"registry_default": 0},
    )
    tap_min: int | None = Field(
        default=None,
        description="Minimum tap position",
        json_schema_extra={"registry_default": 0},
    )
    tap_max: int | None = Field(
        default=None,
        description="Maximum tap position",
        json_schema_extra={"registry_default": 0},
    )
    tap_step: float | None = Field(
        default=None,
        description="Tap step size in percentage of voltage change [Percent]",
        json_schema_extra={"registry_default": 0.0},
    )
    references: str | None = Field(
        default=None,
        description="References for electrical parameters",
    )

    @classmethod
    def list_name(cls) -> str:
        return "transformer_types"
