# GENERATED FILE -- DO NOT EDIT.
# Projected from the component registry by backend/ci_scripts/generate_pydantic_models.py.
# Registry source: PyPSA/PyPSA v1.4.0
# Registry hash: sha256:2a11d2c3e51cf133fe97edc4911ee16524352ade514fc0dcf04575d87d018675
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
