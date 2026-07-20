# GENERATED FILE -- DO NOT EDIT.
# Projected from the component registry by backend/ci_scripts/generate_pydantic_models.py.
# Registry source: PyPSA/PyPSA v1.2.4
# Registry hash: sha256:7b6b06d8bc228ae61fae81b952f3446b63c1ce4ffe09defed9657e058f2befb5
# Regenerate with `make models`; CI runs `make models-check`.

"""GlobalConstraint component model (input fields only)."""

from typing import Literal

from pydantic import ConfigDict, Field
from tz_ps_dw_models import ComponentModel, ExtendedFloat


class GlobalConstraint(ComponentModel):
    """GlobalConstraint write model; exact validation happens server-side against the registry."""

    model_config = ConfigDict(extra="forbid", validate_assignment=True)

    name: str = Field(
        description="Unique name",
    )
    component_type: Literal["GlobalConstraint"] = "GlobalConstraint"
    type: str | None = Field(
        default=None,
        description=(
            'Type of constraint (e.g. "primary energy", '
            '"tech_capacity_expansion_limit", "operational_limit", '
            '"transmission_volume_expansion_limit", '
            '"transmission_expansion_cost_limit")'
        ),
        json_schema_extra={"registry_default": "primary_energy"},
    )
    investment_period: ExtendedFloat | None = Field(
        default=None,
        description=(
            "Investment period for which the constraint is applied. If not specified, "
            "the constraint is applied to all investment periods together."
        ),
        json_schema_extra={"registry_default": "NaN"},
    )
    bus: str | None = Field(
        default=None,
        description=(
            "Bus to which the global constraint applies. Only relevant for "
            '`type="tech_expansion_limit". If not specified, the constraint applies '
            "to all buses."
        ),
    )
    carrier_attribute: str | None = Field(
        default=None,
        description=(
            "If the global constraint is connected with a carrier, name the "
            "associated carrier attribute. This must appear as a column in "
            "`n.carriers`."
        ),
        json_schema_extra={"registry_default": "co2_emissions"},
    )
    sense: str | None = Field(
        default=None,
        description="Constraint sense; must be one of <=, == or >=",
        json_schema_extra={"registry_default": "=="},
    )
    constant: float | None = Field(
        default=None,
        description=(
            "Constant for right-hand-side of constraint for optimisation period. For "
            "a CO~2~ constraint, this would be tonnes of CO~2~."
        ),
        json_schema_extra={"registry_default": 0},
    )

    @classmethod
    def list_name(cls) -> str:
        return "global_constraints"
