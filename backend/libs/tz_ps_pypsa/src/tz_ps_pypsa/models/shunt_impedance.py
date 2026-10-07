# GENERATED FILE -- DO NOT EDIT.
# Projected from the component registry by backend/ci_scripts/generate_pydantic_models.py.
# Registry source: PyPSA/PyPSA v1.3.0
# Registry hash: sha256:e7cc49663f0da40d135391bad42663130e3fb6f5e3f814d2a87fc146368df367
# Regenerate with `make models`; CI runs `make models-check`.

"""ShuntImpedance component model (input fields only)."""

from typing import ClassVar, Literal

from pydantic import ConfigDict, Field
from tz_ps_models import ComponentModel


class ShuntImpedance(ComponentModel):
    """ShuntImpedance write model; exact validation happens server-side against the registry."""

    model_config = ConfigDict(extra="forbid", validate_assignment=True)

    url_token: ClassVar[str] = "shunt_impedances"

    name: str = Field(
        description="Unique name",
    )
    component_type: Literal["ShuntImpedance"] = "ShuntImpedance"
    bus: str = Field(
        description="Name of bus to which shunt impedance is attached.",
    )
    g: float | None = Field(
        default=None,
        description="Shunt conductivity.",
        json_schema_extra={"registry_default": 0.0},
    )
    b: float | None = Field(
        default=None,
        description="Shunt susceptance.",
        json_schema_extra={"registry_default": 0.0},
    )
    sign: float | None = Field(
        default=None,
        description="Power sign (sign convention so that `g>0` withdraws `p` from bus)",
        json_schema_extra={"registry_default": -1.0},
    )
    active: bool | None = Field(
        default=None,
        description="Whether to consider the component as active component or not",
        json_schema_extra={"registry_default": True},
    )
