# GENERATED FILE -- DO NOT EDIT.
# Projected from the component registry by backend/ci_scripts/generate_pydantic_models.py.
# Registry source: PyPSA/PyPSA v1.3.0
# Registry hash: sha256:e7cc49663f0da40d135391bad42663130e3fb6f5e3f814d2a87fc146368df367
# Regenerate with `make models`; CI runs `make models-check`.

"""Load component model (input fields only)."""

from collections.abc import Sequence
from typing import ClassVar, Literal

from pydantic import ConfigDict, Field
from tz_ps_models import ComponentModel, ExtendedFloat


class Load(ComponentModel):
    """Load write model; exact validation happens server-side against the registry."""

    model_config = ConfigDict(extra="forbid", validate_assignment=True)

    url_token: ClassVar[str] = "loads"

    series_fields: ClassVar[frozenset[str]] = frozenset({"p_set", "q_set"})

    name: str = Field(
        description="Unique name",
    )
    component_type: Literal["Load"] = "Load"
    bus: str = Field(
        description="Name of bus to which load is attached.",
    )
    carrier: str | None = Field(
        default=None,
        description="Carrier of the load.",
    )
    type: str | None = Field(
        default=None,
        description="Placeholder for load type. Not implemented.",
    )
    p_set: float | Sequence[ExtendedFloat] | None = Field(
        default=None,
        description=(
            "Active power consumption (positive if the load is consuming power). A "
            "static scalar, or a per-timestep series with one value per timestep."
        ),
        json_schema_extra={"registry_default": 0},
    )
    q_set: float | Sequence[ExtendedFloat] | None = Field(
        default=None,
        description=(
            "Reactive power consumption (positive if the load is inductive). A static "
            "scalar, or a per-timestep series with one value per timestep."
        ),
        json_schema_extra={"registry_default": 0},
    )
    sign: float | None = Field(
        default=None,
        description="Sign (opposite sign to generator)",
        json_schema_extra={"registry_default": -1},
    )
    active: bool | None = Field(
        default=None,
        description="Whether to consider the component in optimisation or not.",
        json_schema_extra={"registry_default": True},
    )
