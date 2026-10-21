# GENERATED FILE -- DO NOT EDIT.
# Projected from the component registry by backend/ci_scripts/generate_pydantic_models.py.
# Registry source: PyPSA/PyPSA v1.4.0
# Registry hash: sha256:cc2f0c22c4d1b9331ad31b55626367cae47cb50dd0697bfeb9dae91d409c0256
# Regenerate with `make models`; CI runs `make models-check`.

"""Generator component model (input fields only)."""

from collections.abc import Mapping, Sequence
from typing import ClassVar, Literal

from pydantic import ConfigDict, Field
from tz_ps_models import ComponentModel, ExtendedFloat
from tz_ps_models.values import CurvePoints


class Generator(ComponentModel):
    """Generator write model; exact validation happens server-side against the registry."""

    model_config = ConfigDict(extra="forbid", validate_assignment=True)

    url_token: ClassVar[str] = "generators"

    series_fields: ClassVar[frozenset[str]] = frozenset(
        {
            "efficiency",
            "marginal_cost",
            "marginal_cost_quadratic",
            "p_max_pu",
            "p_min_pu",
            "p_set",
            "q_set",
            "ramp_limit_down",
            "ramp_limit_up",
            "shut_down_cost",
            "stand_by_cost",
            "start_up_cost",
        }
    )

    curve_fields: ClassVar[frozenset[str]] = frozenset(
        {"capital_cost", "efficiency", "marginal_cost"}
    )

    curve_scaled_by: ClassVar[Mapping[str, str]] = {"efficiency": "p_nom", "marginal_cost": "p_nom"}

    curve_one_sign: ClassVar[frozenset[str]] = frozenset({"efficiency"})

    capacities: ClassVar[frozenset[str]] = frozenset(
        {"p_nom", "p_nom_max", "p_nom_min", "p_nom_mod", "p_nom_set"}
    )

    name: str = Field(
        description="Unique name",
    )
    component_type: Literal["Generator"] = "Generator"
    bus: str = Field(
        description="Name of bus to which generator is attached",
    )
    control: str | None = Field(
        default=None,
        description=(
            'P,Q,V control strategy for power flow, must be "PQ", "PV" or "Slack". '
            'Only relevant for "AC" and "DC" buses.'
        ),
        json_schema_extra={"registry_default": "PQ"},
    )
    type: str | None = Field(
        default=None,
        description="Placeholder for generator type. Not implemented.",
    )
    p_nom: float | None = Field(
        default=None,
        description=(
            "Nominal power for limits  on `p` in optimization. Ignored if `p_nom_extendable=True`."
        ),
        json_schema_extra={"registry_default": 0},
    )
    p_nom_mod: float | None = Field(
        default=None,
        description=(
            "Nominal power of the generator module (e.g. fixed unit size of a nuclear "
            "power plant). Introduces integer variables if set."
        ),
        json_schema_extra={"registry_default": 0},
    )
    p_nom_extendable: bool | None = Field(
        default=None,
        description="Switch to allow capacity `p_nom` to be extended in optimization.",
        json_schema_extra={"registry_default": False},
    )
    p_nom_min: float | None = Field(
        default=None,
        description="If `p_nom` is extendable in optimization, set its minimum value.",
        json_schema_extra={"registry_default": 0},
    )
    p_nom_max: ExtendedFloat | None = Field(
        default=None,
        description=(
            "If `p_nom` is extendable in optimization, set its maximum value (e.g. "
            "limited by technical potential)."
        ),
        json_schema_extra={"registry_default": "Infinity"},
    )
    p_nom_set: float | None = Field(
        default=None,
        description="If `p_nom` is extendable in optimization, set its value.",
    )
    p_min_pu: float | Sequence[ExtendedFloat] | None = Field(
        default=None,
        description=(
            "The minimum output for each snapshot per unit of `p_nom` for the "
            "optimization (e.g. a minimal dispatch level for conventional power "
            "plants). Note that if `committable=False` and `p_min_pu>0`, this "
            "represents a must-run condition. A static scalar, or a per-timestep "
            "series with one value per timestep."
        ),
        json_schema_extra={"registry_default": 0.0},
    )
    p_max_pu: float | Sequence[ExtendedFloat] | None = Field(
        default=None,
        description=(
            "The maximum output for each snapshot per unit of `p_nom` for the "
            "optimization (e.g. changing availability of renewable generators due to "
            "weather conditions or a de-rating of conventional power plants). A "
            "static scalar, or a per-timestep series with one value per timestep."
        ),
        json_schema_extra={"registry_default": 1},
    )
    p_set: float | Sequence[ExtendedFloat] | None = Field(
        default=None,
        description=(
            "Active power set point (for optimisation and power flow) A static "
            "scalar, or a per-timestep series with one value per timestep."
        ),
    )
    p_init: float | None = Field(
        default=None,
        description=(
            "Active power used as a starting point for limiting the ramp in the very "
            "first snapshot (for optimisation)"
        ),
    )
    e_sum_min: ExtendedFloat | None = Field(
        default=None,
        description="The minimum total energy produced during a single optimization horizon.",
        json_schema_extra={"registry_default": "-Infinity"},
    )
    e_sum_max: ExtendedFloat | None = Field(
        default=None,
        description="The maximum total energy produced during a single optimization horizon.",
        json_schema_extra={"registry_default": "Infinity"},
    )
    q_set: float | Sequence[ExtendedFloat] | None = Field(
        default=None,
        description=(
            "Reactive power set point (for power flow) A static scalar, or a "
            "per-timestep series with one value per timestep."
        ),
        json_schema_extra={"registry_default": 0.0},
    )
    sign: float | None = Field(
        default=None,
        description=(
            "Sign denoting the orientation of the dispatch variable (e.g. positive "
            "for generation, negative for consumption)."
        ),
        json_schema_extra={"registry_default": 1},
    )
    carrier: str | None = Field(
        default=None,
        description=(
            "Prime mover energy carrier (e.g. coal, gas, wind, solar); required for "
            "global constraints on primary energy in optimisation"
        ),
    )
    marginal_cost: float | Sequence[ExtendedFloat] | CurvePoints | None = Field(
        default=None,
        description=(
            "Marginal cost of production of 1 MWh. A static scalar, or a per-timestep "
            "series with one value per timestep."
        ),
        json_schema_extra={"registry_default": 0.0},
    )
    marginal_cost_quadratic: float | Sequence[ExtendedFloat] | None = Field(
        default=None,
        description=(
            "Quadratic marginal cost of production of 1 MWh. A static scalar, or a "
            "per-timestep series with one value per timestep."
        ),
        json_schema_extra={"registry_default": 0.0},
    )
    active: bool | None = Field(
        default=None,
        description="Whether to consider the component in optimization or not",
        json_schema_extra={"registry_default": True},
    )
    build_year: int | None = Field(
        default=None,
        description="Build year of the generator.",
        json_schema_extra={"registry_default": 0},
    )
    lifetime: ExtendedFloat | None = Field(
        default=None,
        description="Lifetime of the generator.",
        json_schema_extra={"registry_default": "Infinity"},
    )
    capital_cost: float | CurvePoints | None = Field(
        default=None,
        description=(
            "Fixed period costs of extending `p_nom` by 1 MW (e.g. annuitized "
            "investment costs). Used directly in optimization unless `overnight_cost` "
            "is specified."
        ),
        json_schema_extra={"registry_default": 0},
    )
    overnight_cost: ExtendedFloat | None = Field(
        default=None,
        description=(
            "Overnight (upfront) investment cost per MW. If specified, PyPSA "
            "calculates annuity using `discount_rate` and `lifetime`. Takes "
            "precedence over `capital_cost`."
        ),
        json_schema_extra={"registry_default": "NaN"},
    )
    discount_rate: ExtendedFloat | None = Field(
        default=None,
        description=(
            "Discount rate for annuity calculation when using `overnight_cost`. "
            "Supports 0% rate (simple depreciation)."
        ),
        json_schema_extra={"registry_default": "NaN"},
    )
    fom_cost: float | None = Field(
        default=None,
        description=(
            "Fixed period operation and maintenance costs per MW, added to annuitized "
            "investment cost."
        ),
        json_schema_extra={"registry_default": 0},
    )
    efficiency: float | Sequence[ExtendedFloat] | CurvePoints | None = Field(
        default=None,
        description=(
            "Ratio output and primary energy carrier input (e.g. 0.4 "
            "MWh~elec~/MWh~fuel~). This is required for global constraints on primary "
            "energy in optimization. A static scalar, or a per-timestep series with "
            "one value per timestep."
        ),
        json_schema_extra={"registry_default": 1},
    )
    committable: bool | None = Field(
        default=None,
        description="Apply unit commitment constraints.",
        json_schema_extra={"registry_default": False},
    )
    maintainable: bool | None = Field(
        default=None,
        description="Apply maintenance scheduling constraints.",
        json_schema_extra={"registry_default": False},
    )
    maintenance_duration: float | None = Field(
        default=None,
        description=(
            "Elapsed time per maintenance event. Each event covers consecutive "
            "snapshots whose weightings sum to at least this value. Only if "
            "`maintainable=True`."
        ),
        json_schema_extra={"registry_default": 0},
    )
    maintenance_pu: float | None = Field(
        default=None,
        description=(
            "Fraction of capacity unavailable during maintenance (0-1). Only if "
            "`maintainable=True`."
        ),
        json_schema_extra={"registry_default": 1.0},
    )
    maintenance_events: int | None = Field(
        default=None,
        description=(
            "Number of required maintenance events per optimization horizon. Only if "
            "`maintainable=True`."
        ),
        json_schema_extra={"registry_default": 1},
    )
    start_up_cost: float | Sequence[ExtendedFloat] | None = Field(
        default=None,
        description=(
            "Cost to start up the generator. Only used if `committable=True`. A "
            "static scalar, or a per-timestep series with one value per timestep."
        ),
        json_schema_extra={"registry_default": 0},
    )
    shut_down_cost: float | Sequence[ExtendedFloat] | None = Field(
        default=None,
        description=(
            "Cost to shut down the generator. Only used if `committable=True`. A "
            "static scalar, or a per-timestep series with one value per timestep."
        ),
        json_schema_extra={"registry_default": 0},
    )
    stand_by_cost: float | Sequence[ExtendedFloat] | None = Field(
        default=None,
        description=(
            "Stand-by cost for running the generator. This cost is incurred whenever "
            "the status is 1 (including when the dispatch decision is zero). A static "
            "scalar, or a per-timestep series with one value per timestep."
        ),
        json_schema_extra={"registry_default": 0.0},
    )
    min_up_time: int | None = Field(
        default=None,
        description=(
            "Minimum number of snapshots for status to be 1. Only used if "
            "`committable=True`. Does not consider snapshot weightings."
        ),
        json_schema_extra={"registry_default": 0},
    )
    min_down_time: int | None = Field(
        default=None,
        description=(
            "Minimum number of snapshots for status to be 0. Only used if "
            "`committable=True`. Does not consider snapshot weightings."
        ),
        json_schema_extra={"registry_default": 0},
    )
    up_time_before: int | None = Field(
        default=None,
        description=(
            "Number of snapshots that the generator was online before the first "
            "optimized snapshot. Replaced by the solved status if earlier snapshots "
            "were already optimized. Only used if `committable=True`. Does not "
            "consider snapshot weightings."
        ),
        json_schema_extra={"registry_default": 1},
    )
    down_time_before: int | None = Field(
        default=None,
        description=(
            "Number of snapshots that the generator was offline before the first "
            "optimized snapshot. Replaced by the solved status if earlier snapshots "
            "were already optimized. Takes precedence over `up_time_before` if "
            "positive. Only used if `committable=True`. Does not consider snapshot "
            "weightings."
        ),
        json_schema_extra={"registry_default": 0},
    )
    ramp_limit_up: ExtendedFloat | Sequence[ExtendedFloat] | None = Field(
        default=None,
        description=(
            "Maximum active power increase from one snapshot to the next, per unit of "
            "the nominal power. Ignored if NaN. Does not consider snapshot "
            "weightings. A static scalar, or a per-timestep series with one value per "
            "timestep."
        ),
        json_schema_extra={"registry_default": "NaN"},
    )
    ramp_limit_down: ExtendedFloat | Sequence[ExtendedFloat] | None = Field(
        default=None,
        description=(
            "Maximum active power decrease from one snapshot to the next, per unit of "
            "the nominal power. Ignored if NaN. Does not consider snapshot "
            "weightings. A static scalar, or a per-timestep series with one value per "
            "timestep."
        ),
        json_schema_extra={"registry_default": "NaN"},
    )
    ramp_limit_start_up: ExtendedFloat | None = Field(
        default=None,
        description=(
            "Maximum active power increase at start up, per unit of the nominal "
            "power. Only used if `committable=True`. Ignored if NaN."
        ),
        json_schema_extra={"registry_default": "NaN"},
    )
    ramp_limit_shut_down: ExtendedFloat | None = Field(
        default=None,
        description=(
            "Maximum active power decrease at shut down, per unit of the nominal "
            "power. Only used if `committable=True`. Ignored if NaN."
        ),
        json_schema_extra={"registry_default": "NaN"},
    )
    weight: float | None = Field(
        default=None,
        description="Weighting of a generator. Only used for network clustering.",
        json_schema_extra={"registry_default": 1},
    )
