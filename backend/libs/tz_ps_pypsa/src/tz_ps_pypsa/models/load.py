# GENERATED FILE -- DO NOT EDIT.
# Projected from the component registry by backend/ci_scripts/generate_pydantic_models.py.
# Registry source: PyPSA/PyPSA v1.2.4
# Registry hash: sha256:45e2a3805415d119ba55f36a86ac248c38a3c48d832cc7197eb6478602743823
# Regenerate with `make models`; CI runs `make models-check`.

"""Load component model (input fields only)."""

from collections.abc import Sequence
from typing import ClassVar, Literal

from pydantic import ConfigDict, Field
from tz_ps_models import ComponentModel, ExtendedFloat


class Load(ComponentModel):
    """Load write model; exact validation happens server-side against the registry."""

    model_config = ConfigDict(extra="forbid", validate_assignment=True)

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
            "Active power consumption (positive if the load is consuming power). [MW] "
            "A static scalar, or a per-timestep series with one value per timestep."
        ),
        json_schema_extra={"registry_default": 0},
    )
    q_set: float | Sequence[ExtendedFloat] | None = Field(
        default=None,
        description=(
            "Reactive power consumption (positive if the load is inductive). [MVar] A "
            "static scalar, or a per-timestep series with one value per timestep."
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

    @classmethod
    def list_name(cls) -> str:
        return "loads"
