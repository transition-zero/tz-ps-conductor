# GENERATED FILE -- DO NOT EDIT.
# Projected from the component registry by backend/ci_scripts/generate_pydantic_models.py.
# Registry source: PyPSA/PyPSA v1.3.0
# Registry hash: sha256:e7cc49663f0da40d135391bad42663130e3fb6f5e3f814d2a87fc146368df367
# Regenerate with `make models`; CI runs `make models-check`.

"""Shape component model (input fields only)."""

from typing import ClassVar, Literal

from pydantic import ConfigDict, Field
from tz_ps_models import ComponentModel


class Shape(ComponentModel):
    """Shape write model; exact validation happens server-side against the registry."""

    model_config = ConfigDict(extra="forbid", validate_assignment=True)

    url_token: ClassVar[str] = "shapes"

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
