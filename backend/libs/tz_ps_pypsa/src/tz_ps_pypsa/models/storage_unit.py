# GENERATED FILE -- DO NOT EDIT.
# Projected from the component registry by backend/ci_scripts/generate_pydantic_models.py.
# Registry source: PyPSA/PyPSA v1.3.0
# Registry hash: sha256:a5b713cf40e585be2f79b01427b6ca471eed4a394708dcc0f30e86e69c81d8bb
# Regenerate with `make models`; CI runs `make models-check`.

"""StorageUnit component model (input fields only)."""

from collections.abc import Mapping, Sequence
from typing import ClassVar, Literal

from pydantic import ConfigDict, Field
from tz_ps_models import ComponentModel, ExtendedFloat


class StorageUnit(ComponentModel):
    """StorageUnit write model; exact validation happens server-side against the registry."""

    model_config = ConfigDict(extra="forbid", validate_assignment=True)

    series_fields: ClassVar[frozenset[str]] = frozenset(
        {
            "efficiency_dispatch",
            "efficiency_store",
            "inflow",
            "marginal_cost",
            "marginal_cost_quadratic",
            "marginal_cost_storage",
            "p_dispatch_set",
            "p_max_pu",
            "p_min_pu",
            "p_set",
            "p_store_set",
            "q_set",
            "spill_cost",
            "standing_loss",
            "state_of_charge_set",
        }
    )

    curve_fields: ClassVar[frozenset[str]] = frozenset({"capital_cost", "marginal_cost"})

    curve_scaled_by: ClassVar[Mapping[str, str]] = {"marginal_cost": "p_nom"}

    name: str = Field(
        description="Unique name",
    )
    component_type: Literal["StorageUnit"] = "StorageUnit"
    bus: str = Field(
        description="Name of bus to which storage unit is attached.",
    )
    control: str | None = Field(
        default=None,
        description='P,Q,V control strategy for PF, must be "PQ", "PV" or "Slack".',
        json_schema_extra={"registry_default": "PQ"},
    )
    type: str | None = Field(
        default=None,
        description="Placeholder for storage unit type. Not yet implemented.",
    )
    p_nom: float | None = Field(
        default=None,
        description=(
            "Nominal power for limits on `p` in optimisation. Ignored if "
            "`p_nom_extendable=True`. [MW]"
        ),
        json_schema_extra={"registry_default": 0},
    )
    p_nom_mod: float | None = Field(
        default=None,
        description=(
            "Nominal power of the storage unit module. Introduces integer variables if set. [MW]"
        ),
        json_schema_extra={"registry_default": 0},
    )
    p_nom_extendable: bool | None = Field(
        default=None,
        description="Switch to allow capacity `p_nom` to be extended in optimisation.",
        json_schema_extra={"registry_default": False},
    )
    p_nom_min: float | None = Field(
        default=None,
        description="If `p_nom_extendable=True`, set the minimum value of `p_nom_opt`. [MW]",
        json_schema_extra={"registry_default": 0},
    )
    p_nom_max: ExtendedFloat | None = Field(
        default=None,
        description="If `p_nom_extendable=True`, set the maximum value of `p_nom_opt`. [MW]",
        json_schema_extra={"registry_default": "Infinity"},
    )
    p_nom_set: float | None = Field(
        default=None,
        description="If `p_nom_extendable=True`, set the value of `p_nom_opt`. [MW]",
    )
    p_min_pu: float | Sequence[ExtendedFloat] | None = Field(
        default=None,
        description=(
            "The minimum output for each snapshot per unit of `p_nom` for the "
            "optimisation. Negative sign implies storing mode withdrawing power from "
            "bus. [per unit] A static scalar, or a per-timestep series with one value "
            "per timestep."
        ),
        json_schema_extra={"registry_default": -1},
    )
    p_max_pu: float | Sequence[ExtendedFloat] | None = Field(
        default=None,
        description=(
            "The maximum output for each snapshot per unit of `p_nom` for the "
            "optimisation. Positive sign implies discharging mode injecting power "
            "into bus. [per unit] A static scalar, or a per-timestep series with one "
            "value per timestep."
        ),
        json_schema_extra={"registry_default": 1},
    )
    p_set: float | Sequence[ExtendedFloat] | None = Field(
        default=None,
        description=(
            "Active power set point. Sets p directly in power flow. In LOPF "
            "optimisation constrains net power (p_dispatch - p_store) [MW] A static "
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
    p_dispatch_set: ExtendedFloat | Sequence[ExtendedFloat] | None = Field(
        default=None,
        description=(
            "Active power dispatch set point (for optimisation only) [MW] A static "
            "scalar, or a per-timestep series with one value per timestep."
        ),
        json_schema_extra={"registry_default": "NaN"},
    )
    p_store_set: ExtendedFloat | Sequence[ExtendedFloat] | None = Field(
        default=None,
        description=(
            "Active power charging set point (for optimisation only) [MW] A static "
            "scalar, or a per-timestep series with one value per timestep."
        ),
        json_schema_extra={"registry_default": "NaN"},
    )
    sign: float | None = Field(
        default=None,
        description="Sign denoting the orientation of the dispatch variable.",
        json_schema_extra={"registry_default": 1},
    )
    carrier: str | None = Field(
        default=None,
        description=(
            "Prime mover energy carrier (e.g. coal, gas, wind, solar); required for "
            "global constraints on primary energy in optimisation"
        ),
    )
    spill_cost: float | Sequence[ExtendedFloat] | None = Field(
        default=None,
        description=(
            "Cost of spilling 1 MWh [currency/MWh] A static scalar, or a per-timestep "
            "series with one value per timestep."
        ),
        json_schema_extra={"registry_default": 0},
    )
    marginal_cost: float | Sequence[ExtendedFloat] | Mapping[float, float] | None = Field(
        default=None,
        description=(
            "Marginal cost of production (discharge) of 1 MWh. [currency/MWh] A "
            "static scalar, or a per-timestep series with one value per timestep."
        ),
        json_schema_extra={"registry_default": 0},
    )
    marginal_cost_quadratic: float | Sequence[ExtendedFloat] | None = Field(
        default=None,
        description=(
            "Quadratic marginal cost of production (discharge) of 1 MWh. "
            "[currency/MWh] A static scalar, or a per-timestep series with one value "
            "per timestep."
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
            "Fixed period costs of extending `p_nom` by 1 MW (e.g. annuitized "
            "investment costs). Used directly unless `overnight_cost` is specified. "
            "[currency/MW]"
        ),
        json_schema_extra={"registry_default": 0},
    )
    overnight_cost: ExtendedFloat | None = Field(
        default=None,
        description=(
            "Overnight (upfront) investment cost per MW. If specified, PyPSA "
            "calculates annuity using `discount_rate` and `lifetime`. Takes "
            "precedence over `capital_cost`. [currency/MW]"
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
            "Fixed period operation and maintenance costs per MW, added to annuitized "
            "investment cost. [currency/MW]"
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
    state_of_charge_initial: float | None = Field(
        default=None,
        description="State of charge before the snapshots in the optimisation. [MWh]",
        json_schema_extra={"registry_default": 0},
    )
    state_of_charge_initial_per_period: bool | None = Field(
        default=None,
        description=(
            "Switch: if True, the state of charge at the beginning of an investment "
            "period is set to `state_of_charge_initial`."
        ),
        json_schema_extra={"registry_default": False},
    )
    state_of_charge_set: ExtendedFloat | Sequence[ExtendedFloat] | None = Field(
        default=None,
        description=(
            "State of charge set points for snapshots in the optimisation. [MWh] A "
            "static scalar, or a per-timestep series with one value per timestep."
        ),
        json_schema_extra={"registry_default": "NaN"},
    )
    cyclic_state_of_charge: bool | None = Field(
        default=None,
        description=(
            "Switch: if True, then `state_of_charge_initial` is ignored and the "
            "initial state of charge is set to the final state of charge for the "
            "group of snapshots in the optimisation (`soc[-1] = "
            "soc[len(snapshots)-1]`)."
        ),
        json_schema_extra={"registry_default": False},
    )
    cyclic_state_of_charge_per_period: bool | None = Field(
        default=None,
        description=(
            "Switch: if True, the cyclic constraints are applied to each investment "
            "period separately."
        ),
        json_schema_extra={"registry_default": False},
    )
    max_hours: float | None = Field(
        default=None,
        description=(
            "Maximum state of charge capacity in terms of hours at full output power "
            "capacity `p_nom` [hours]"
        ),
        json_schema_extra={"registry_default": 1},
    )
    efficiency_store: float | Sequence[ExtendedFloat] | None = Field(
        default=None,
        description=(
            "Efficiency of storage on the way into the storage. [per unit] A static "
            "scalar, or a per-timestep series with one value per timestep."
        ),
        json_schema_extra={"registry_default": 1},
    )
    efficiency_dispatch: float | Sequence[ExtendedFloat] | None = Field(
        default=None,
        description=(
            "Efficiency of storage on the way out of the storage. [per unit] A static "
            "scalar, or a per-timestep series with one value per timestep."
        ),
        json_schema_extra={"registry_default": 1},
    )
    standing_loss: float | Sequence[ExtendedFloat] | None = Field(
        default=None,
        description=(
            "Losses per hour to state of charge. [per unit] A static scalar, or a "
            "per-timestep series with one value per timestep."
        ),
        json_schema_extra={"registry_default": 0},
    )
    inflow: float | Sequence[ExtendedFloat] | None = Field(
        default=None,
        description=(
            "Inflow to the state of charge (e.g. due to river inflow in hydro "
            "reservoir). [MW] A static scalar, or a per-timestep series with one "
            "value per timestep."
        ),
        json_schema_extra={"registry_default": 0},
    )

    @classmethod
    def list_name(cls) -> str:
        return "storage_units"
