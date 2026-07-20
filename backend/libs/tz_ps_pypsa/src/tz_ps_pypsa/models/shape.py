# GENERATED FILE -- DO NOT EDIT.
# Projected from the component registry by backend/ci_scripts/generate_pydantic_models.py.
# Registry source: PyPSA/PyPSA v1.2.4
# Registry hash: sha256:7b6b06d8bc228ae61fae81b952f3446b63c1ce4ffe09defed9657e058f2befb5
# Regenerate with `make models`; CI runs `make models-check`.

"""Shape component model (input fields only)."""

from typing import Literal

from pydantic import ConfigDict, Field
from tz_ps_dw_models import ComponentModel


class Shape(ComponentModel):
    """Shape write model; exact validation happens server-side against the registry."""

    model_config = ConfigDict(extra="forbid", validate_assignment=True)

    name: str = Field(
        description="Unique name",
    )
    component_type: Literal["Shape"] = "Shape"
    geometry: str | None = Field(
        default=None,
        description="Geometry WKT geometry string.",
    )
    component: str | None = Field(
        default=None,
        description="Component type",
    )
    idx: str | None = Field(
        default=None,
        description="Name of the component in index.",
    )
    type: str | None = Field(
        default=None,
        description="Type of geometry",
    )

    @classmethod
    def list_name(cls) -> str:
        return "shapes"
