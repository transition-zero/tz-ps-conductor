# GENERATED FILE -- DO NOT EDIT.
# Projected from the component registry by backend/ci_scripts/generate_pydantic_models.py.
# Registry source: PyPSA/PyPSA v1.3.0
# Registry hash: sha256:65ca94b6810d0564f6f878dfed316a5c2a38b90457e44d30cee34ae69e12eb88
# Regenerate with `make models`; CI runs `make models-check`.

"""Carrier component model (input fields only)."""

from typing import ClassVar, Literal

from pydantic import ConfigDict, Field
from tz_ps_models import ComponentModel, ExtendedFloat


class Carrier(ComponentModel):
    """Carrier write model; exact validation happens server-side against the registry."""

    model_config = ConfigDict(extra="forbid", validate_assignment=True)

    url_token: ClassVar[str] = "carriers"

    capacities: ClassVar[frozenset[str]] = frozenset({"max_growth"})

    name: str = Field(
        description="Unique name",
    )
    component_type: Literal["Carrier"] = "Carrier"
    co2_emissions: float | None = Field(
        default=None,
        description=(
            "Emissions in tCO~2~ per MWh of primary energy (e.g. methane has 0.2 "
            "tCO~2~/MWh~thermal~)."
        ),
        json_schema_extra={"registry_default": 0},
    )
    color: str | None = Field(
        default=None,
        description=(
            "Color for plotting (e.g. `matplotlib` [named "
            "colors](https://matplotlib.org/stable/gallery/color/named_colors.html) "
            'or hexadecimal color codes like "#AB9812")'
        ),
    )
    nice_name: str | None = Field(
        default=None,
        description=(
            'Descriptive name for statistics and visualisations (e.g. "Natural Gas" '
            "for carrier `gas`)"
        ),
    )
    max_growth: ExtendedFloat | None = Field(
        default=None,
        description="Maximum new installed capacity per investment period",
        json_schema_extra={"registry_default": "Infinity"},
    )
    max_relative_growth: float | None = Field(
        default=None,
        description="Maximum capacity ratio for new installed capacity per investment period",
        json_schema_extra={"registry_default": 0},
    )
