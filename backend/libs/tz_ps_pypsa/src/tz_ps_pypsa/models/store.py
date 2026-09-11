# GENERATED FILE -- DO NOT EDIT.
# Projected from the component registry by backend/ci_scripts/generate_pydantic_models.py.
# Registry source: PyPSA/PyPSA v1.3.0
# Registry hash: sha256:a5b713cf40e585be2f79b01427b6ca471eed4a394708dcc0f30e86e69c81d8bb
# Regenerate with `make models`; CI runs `make models-check`.

"""Store component model (input fields only)."""

from collections.abc import Mapping, Sequence
from typing import ClassVar, Literal

from pydantic import ConfigDict, Field
from tz_ps_models import ComponentModel, ExtendedFloat


class Store(ComponentModel):
    """Store write model; exact validation happens server-side against the registry."""

    model_config = ConfigDict(extra="forbid", validate_assignment=True)

    series_fields: ClassVar[frozenset[str]] = frozenset(
        {
            "e_max_pu",
            "e_min_pu",
            "e_set",
            "marginal_cost",
            "marginal_cost_quadratic",
            "marginal_cost_storage",
            "p_set",
            "q_set",
            "standing_loss",
        }
    )

    curve_fields: ClassVar[frozenset[str]] = frozenset({"capital_cost", "marginal_cost"})

    curve_scaled_by: ClassVar[Mapping[str, str]] = {"marginal_cost": "e_nom"}

    name: str = Field(
        description="Unique name",
    )
    component_type: Literal["Store"] = "Store"
    bus: str = Field(
        description="Name of bus to which store is attached.",
    )
    type: str | None = Field(
        default=None,
        description="Placeholder for store type. Not yet implemented.",
    )
    carrier: str | None = Field(
        default=None,
        description="Carrier of the store.",
    )
    e_nom: float | None = Field(
        default=None,
        description=(
            "Nominal energy capacity (i.e. limit on `e`). Ignored if `e_nom_extendable=True`. [MWh]"
        ),
        json_schema_extra={"registry_default": 0},
    )
    e_nom_mod: float | None = Field(
        default=None,
        description=(
            "Nominal energy capacity of the store module. Introduces integer "
            "variables if set. [MWh]"
        ),
        json_schema_extra={"registry_default": 0},
    )
    e_nom_extendable: bool | None = Field(
        default=None,
        description="Switch to allow capacity `e_nom` to be extended in optimisation.",
        json_schema_extra={"registry_default": False},
    )
    e_nom_min: float | None = Field(
        default=None,
        description="If `e_nom_extendable=True`, set the minimum value of `e_nom_opt`. [MWh]",
        json_schema_extra={"registry_default": 0},
    )
    e_nom_max: ExtendedFloat | None = Field(
        default=None,
        description="If `e_nom_extendable=True`, set the maximum value of `e_nom_opt`. [MWh]",
        json_schema_extra={"registry_default": "Infinity"},
    )
    e_nom_set: float | None = Field(
        default=None,
        description="If `e_nom_extendable=True`, set the value of `e_nom_opt`. [MWh]",
    )
    e_min_pu: float | Sequence[ExtendedFloat] | None = Field(
        default=None,
        description=(
            "Minimal value of `e` relative to `e_nom` for the optimisation. [per "
            "unit] A static scalar, or a per-timestep series with one value per "
            "timestep."
        ),
        json_schema_extra={"registry_default": 0},
    )
    e_max_pu: float | Sequence[ExtendedFloat] | None = Field(
        default=None,
        description=(
            "Maximal value of `e` relative to `e_nom` for the optimisation. [per "
            "unit] A static scalar, or a per-timestep series with one value per "
            "timestep."
        ),
        json_schema_extra={"registry_default": 1},
    )
    e_initial: float | None = Field(
        default=None,
        description="Energy before the snapshots in the optimisation. [MWh]",
        json_schema_extra={"registry_default": 0},
    )
    e_initial_per_period: bool | None = Field(
        default=None,
        description=(
            "Switch: if True, then at the beginning of each investment period `e` is "
            "set to `e_initial`."
        ),
        json_schema_extra={"registry_default": False},
    )
    e_cyclic: bool | None = Field(
        default=None,
        description=(
            "Switch: if True, then `e_initial` is ignored and the initial energy is "
            "set to the final energy for the group of snapshots in the optimisation."
        ),
        json_schema_extra={"registry_default": False},
    )
    e_cyclic_per_period: bool | None = Field(
        default=None,
        description=(
            "Switch: if True, then the cyclic constraints are applied to each "
            "investment period separately."
        ),
        json_schema_extra={"registry_default": False},
    )
    p_set: float | Sequence[ExtendedFloat] | None = Field(
        default=None,
        description=(
            "Active power set point (for optimisation and power flow) [MW] A static "
            "scalar, or a per-timestep series with one value per timestep."
        ),
    )
    q_set: float | Sequence[ExtendedFloat] | None = Field(
        default=None,
        description=(
            "Reactive power set point (for power flow only) [MVar] A static scalar, "
            "or a per-timestep series with one value per timestep."
        ),
        json_schema_extra={"registry_default": 0},
    )
    e_set: ExtendedFloat | Sequence[ExtendedFloat] | None = Field(
        default=None,
        description=(
            "Fixed energy filling level set point (for optimisation only) [MWh] A "
            "static scalar, or a per-timestep series with one value per timestep."
        ),
        json_schema_extra={"registry_default": "NaN"},
    )
    sign: float | None = Field(
        default=None,
        description="Sign denoting orientation of the energy variable (`e`).",
        json_schema_extra={"registry_default": 1},
    )
    marginal_cost: float | Sequence[ExtendedFloat] | Mapping[float, float] | None = Field(
        default=None,
        description=(
            "Marginal cost of net dispatch of 1 MWh (positive `p` incurs cost; "
            "negative `p` is credited). [currency/MWh] A static scalar, or a "
            "per-timestep series with one value per timestep."
        ),
        json_schema_extra={"registry_default": 0},
    )
    marginal_cost_quadratic: float | Sequence[ExtendedFloat] | None = Field(
        default=None,
        description=(
            "Quadratic marginal cost of net dispatch of 1 MWh. [currency/MWh] A "
            "static scalar, or a per-timestep series with one value per timestep."
        ),
        json_schema_extra={"registry_default": 0},
    )
    marginal_cost_storage: float | Sequence[ExtendedFloat] | None = Field(
        default=None,
        description=(
            "Marginal cost of energy storage of 1 MWh for one hour. [currency/MWh/h] "
            "A static scalar, or a per-timestep series with one value per timestep."
        ),
        json_schema_extra={"registry_default": 0},
    )
    capital_cost: float | Mapping[float, float] | None = Field(
        default=None,
        description=(
            "Fixed period costs of extending `e_nom` by 1 MWh (e.g. annuitized "
            "investment costs). Used directly unless `overnight_cost` is specified. "
            "[currency/MWh]"
        ),
        json_schema_extra={"registry_default": 0},
    )
    overnight_cost: ExtendedFloat | None = Field(
        default=None,
        description=(
            "Overnight (upfront) investment cost per MWh. If specified, PyPSA "
            "calculates annuity using `discount_rate` and `lifetime`. Takes "
            "precedence over `capital_cost`. [currency/MWh]"
        ),
        json_schema_extra={"registry_default": "NaN"},
    )
    discount_rate: ExtendedFloat | None = Field(
        default=None,
        description=(
            "Discount rate for annuity calculation when using `overnight_cost`. "
            "Supports 0% rate (simple depreciation). [per unit]"
        ),
        json_schema_extra={"registry_default": "NaN"},
    )
    fom_cost: float | None = Field(
        default=None,
        description=(
            "Fixed period operation and maintenance costs per MWh, added to "
            "annuitized investment cost. [currency/MWh]"
        ),
        json_schema_extra={"registry_default": 0},
    )
    standing_loss: float | Sequence[ExtendedFloat] | None = Field(
        default=None,
        description=(
            "Losses per hour to energy level. [per unit] A static scalar, or a "
            "per-timestep series with one value per timestep."
        ),
        json_schema_extra={"registry_default": 0},
    )
    active: bool | None = Field(
        default=None,
        description="Whether to consider the component in optimisation or not",
        json_schema_extra={"registry_default": True},
    )
    build_year: int | None = Field(
        default=None,
        description="Build year [year]",
        json_schema_extra={"registry_default": 0},
    )
    lifetime: ExtendedFloat | None = Field(
        default=None,
        description="Lifetime [years]",
        json_schema_extra={"registry_default": "Infinity"},
    )

    @classmethod
    def list_name(cls) -> str:
        return "stores"
