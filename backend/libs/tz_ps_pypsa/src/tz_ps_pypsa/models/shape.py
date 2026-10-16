# GENERATED FILE -- DO NOT EDIT.
# Projected from the component registry by backend/ci_scripts/generate_pydantic_models.py.
# Registry source: PyPSA/PyPSA v1.3.0
# Registry hash: sha256:c129a674ed3c66291f0ec3ec3d308a4b5303e4af66d562a7519f2b0dc289ef37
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
