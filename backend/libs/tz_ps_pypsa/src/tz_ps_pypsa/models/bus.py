# GENERATED FILE -- DO NOT EDIT.
# Projected from the component registry by backend/ci_scripts/generate_pydantic_models.py.
# Registry source: PyPSA/PyPSA v1.2.4
# Registry hash: sha256:4963ba2754dc88013c08d145cae3a9767e804fc80a0a3d9ff18f344251f7ba9c
# Regenerate with `make models`; CI runs `make models-check`.

"""Bus component model (input fields only)."""

from collections.abc import Sequence
from typing import ClassVar, Literal

from pydantic import ConfigDict, Field
from tz_ps_models import ComponentModel, ExtendedFloat


class Bus(ComponentModel):
    """Bus write model; exact validation happens server-side against the registry."""

    model_config = ConfigDict(extra="forbid", validate_assignment=True)

    series_fields: ClassVar[frozenset[str]] = frozenset({"v_mag_pu_set"})

    name: str = Field(
        description="Unique name",
    )
    component_type: Literal["Bus"] = "Bus"
    v_nom: float | None = Field(
        default=None,
        description="Nominal voltage [kV]",
        json_schema_extra={"registry_default": 1},
    )
    type: str | None = Field(
        default=None,
        description="Placeholder for bus type. Not implemented.",
    )
    x: float | None = Field(
        default=None,
        description=(
            "Longitude; the Spatial Reference System Identifier (SRID) is set in `n.srid`."
        ),
        json_schema_extra={"registry_default": 0},
    )
    y: float | None = Field(
        default=None,
        description=(
            "Latitude; the Spatial Reference System Identifier (SRID) is set in `n.srid`."
        ),
        json_schema_extra={"registry_default": 0},
    )
    carrier: str | None = Field(
        default=None,
        description='Carrier, such as "AC", "DC", "heat" or "gas".',
        json_schema_extra={"registry_default": "AC"},
    )
    unit: str | None = Field(
        default=None,
        description=(
            'Unit of the bus\' carrier if the implicitly assumed unit ("MW") is '
            'inappropriate (e.g. "t/h"). Only descriptive. Does not influence any '
            "PyPSA functions."
        ),
    )
    location: str | None = Field(
        default=None,
        description=(
            "Location of the bus. Does not influence the optimisation model but can "
            "be used for aggregation with `n.statistics`."
        ),
    )
    v_mag_pu_set: float | Sequence[ExtendedFloat] | None = Field(
        default=None,
        description=(
            "Voltage magnitude set point, per unit of `v_nom`. [per unit] A static "
            "scalar, or a per-timestep series with one value per timestep."
        ),
        json_schema_extra={"registry_default": 1},
    )
    v_mag_pu_min: float | None = Field(
        default=None,
        description=(
            "Minimum desired voltage, per unit of `v_nom`. Placeholder attribute not "
            "currently used by any functions. [per unit]"
        ),
        json_schema_extra={"registry_default": 0},
    )
    v_mag_pu_max: ExtendedFloat | None = Field(
        default=None,
        description=(
            "Maximum desired voltage, per unit of `v_nom`.  Placeholder attribute not "
            "currently used by any functions. [per unit]"
        ),
        json_schema_extra={"registry_default": "Infinity"},
    )

    @classmethod
    def list_name(cls) -> str:
        return "buses"
