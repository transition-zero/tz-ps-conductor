# GENERATED FILE -- DO NOT EDIT.
# Projected from the component registry by backend/ci_scripts/generate_pydantic_models.py.
# Registry source: PyPSA/PyPSA v1.3.0
# Registry hash: sha256:a5b713cf40e585be2f79b01427b6ca471eed4a394708dcc0f30e86e69c81d8bb
# Regenerate with `make models`; CI runs `make models-check`.

"""Transformer component model (input fields only)."""

from collections.abc import Mapping, Sequence
from typing import ClassVar, Literal

from pydantic import ConfigDict, Field
from tz_ps_models import ComponentModel, ExtendedFloat


class Transformer(ComponentModel):
    """Transformer write model; exact validation happens server-side against the registry."""

    model_config = ConfigDict(extra="forbid", validate_assignment=True)

    series_fields: ClassVar[frozenset[str]] = frozenset({"phase_shift", "s_max_pu"})

    curve_fields: ClassVar[frozenset[str]] = frozenset({"capital_cost"})

    name: str = Field(
        description="Unique name",
    )
    component_type: Literal["Transformer"] = "Transformer"
    bus0: str = Field(
        description=(
            "Name of origin bus (typically higher voltage) to which transformer is attached."
        ),
    )
    bus1: str = Field(
        description=(
            "Name of destination bus (typically lower voltage) to which transformer is attached."
        ),
    )
    type: str | None = Field(
        default=None,
        description=(
            "Name of 2-winding transformer standard type. If this is not an empty "
            'string "", the transformer type impedance parameters are taken from the '
            "standard type along with `num_parallel`. This will override any values "
            "set in `r`, `x`, `g`, `b`, `s_nom`, `tap_ratio`, `tap_side` and "
            "`phase_shift`. If the string is empty, values manually provided for `r`, "
            "`x`, etc. are taken."
        ),
    )
    model: str | None = Field(
        default=None,
        description=(
            'Model used for admittance matrix; can be "t" or "pi"; defaults to "t" '
            "following physics and DIgSILENT PowerFactory"
        ),
        json_schema_extra={"registry_default": "t"},
    )
    x: float | None = Field(
        default=None,
        description=(
            "Series reactance (per unit, using `s_nom` as base power and `v_nom` as "
            "base voltage); must be non-zero for AC branch in linear power flow. "
            "Series impedance $z = r + jx$ must be non-zero for the non-linear power "
            "flow. Ignored if type defined. [per unit]"
        ),
        json_schema_extra={"registry_default": 0},
    )
    r: float | None = Field(
        default=None,
        description=(
            "Series resistance (per unit, using `s_nom` as base power and `v_nom` as "
            "base voltage); must be non-zero for DC branch in linear power flow. "
            "Series impedance $z = r + jx$ must be non-zero for the non-linear power "
            "flow. Ignored if type defined. [per unit]"
        ),
        json_schema_extra={"registry_default": 0},
    )
    g: float | None = Field(
        default=None,
        description=(
            "Shunt conductivity (per unit, using `s_nom` as base power and `v_nom` as "
            "base voltage). Ignored if type defined. [per unit]"
        ),
        json_schema_extra={"registry_default": 0},
    )
    b: float | None = Field(
        default=None,
        description=(
            "Shunt susceptance (per unit, using `s_nom` as base power and `v_nom` as "
            "base voltage). Ignored if type defined. [per unit]"
        ),
        json_schema_extra={"registry_default": 0},
    )
    s_nom: float | None = Field(
        default=None,
        description=(
            "Limit of apparent power which can pass through branch in either "
            "direction. Ignored if `s_nom_extendable=True`. [MVA]"
        ),
        json_schema_extra={"registry_default": 0},
    )
    s_nom_mod: float | None = Field(
        default=None,
        description=(
            "Modular unit size of transformer expansion of `s_nom`. Introduces "
            "integer variables. [MVA]"
        ),
        json_schema_extra={"registry_default": 0},
    )
    s_nom_extendable: bool | None = Field(
        default=None,
        description="Switch to allow capacity `s_nom` to be extended in optimisation.",
        json_schema_extra={"registry_default": False},
    )
    s_nom_min: float | None = Field(
        default=None,
        description="If `s_nom_extendable=True`, set the minimum value of `s_nom_opt`. [MVA]",
        json_schema_extra={"registry_default": 0},
    )
    s_nom_max: ExtendedFloat | None = Field(
        default=None,
        description="If `s_nom_extendable=True`, set the maximum value of `s_nom_opt`. [MVA]",
        json_schema_extra={"registry_default": "Infinity"},
    )
    s_nom_set: float | None = Field(
        default=None,
        description=(
            "If `s_nom` is extendable in optimization, set the value of `s_nom_opt`. [MVA]"
        ),
    )
    s_max_pu: float | Sequence[ExtendedFloat] | None = Field(
        default=None,
        description=(
            "The maximum allowed absolute flow per unit of `s_nom` for the "
            "oprimisation. [per unit] A static scalar, or a per-timestep series with "
            "one value per timestep."
        ),
        json_schema_extra={"registry_default": 1},
    )
    capital_cost: float | Mapping[float, float] | None = Field(
        default=None,
        description=(
            "Fixed period costs of extending `s_nom` by 1 MVA (e.g. annuitized "
            "investment costs). Used directly unless `overnight_cost` is specified. "
            "[currency/MVA]"
        ),
        json_schema_extra={"registry_default": 0},
    )
    overnight_cost: ExtendedFloat | None = Field(
        default=None,
        description=(
            "Overnight (upfront) investment cost per MVA. If specified, PyPSA "
            "calculates annuity using `discount_rate` and `lifetime`. Takes "
            "precedence over `capital_cost`. [currency/MVA]"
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
            "Fixed period operation and maintenance costs, added to annuitized "
            "investment cost. [currency/MVA]"
        ),
        json_schema_extra={"registry_default": 0},
    )
    num_parallel: float | None = Field(
        default=None,
        description=(
            "When `type` is set, this is the number of parallel transformers (can "
            'also be fractional). If `type` is empty "" this value is ignored.'
        ),
        json_schema_extra={"registry_default": 1},
    )
    tap_ratio: float | None = Field(
        default=None,
        description=(
            "Ratio of per unit voltages at each bus for tap changed. Ignored if type "
            "defined. [per unit]"
        ),
        json_schema_extra={"registry_default": 1},
    )
    tap_side: int | None = Field(
        default=None,
        description=(
            "Defines if tap changer is modelled at the primary 0 side (usually "
            "high-voltage) or the secondary 1 side (usually low voltage) (must be 0 "
            "or 1, defaults to 0). Ignored if type defined."
        ),
        json_schema_extra={"registry_default": 0},
    )
    tap_position: int | None = Field(
        default=None,
        description=(
            "If the transformer has a `type`, the absolute tap position on the same "
            "scale as `tap_min`/`tap_neutral`/`tap_max`. The off-nominal voltage "
            "ratio is computed from the offset to `tap_neutral`, so the nominal ratio "
            "(`tap_ratio` = 1) is obtained when `tap_position == tap_neutral`."
        ),
        json_schema_extra={"registry_default": 0},
    )
    phase_shift: float | Sequence[ExtendedFloat] | None = Field(
        default=None,
        description=(
            "Voltage phase angle shift setpoint. Ignored if type defined. Sign "
            "convention follows `pf`/`lpf`: the realised flow is P = (theta0 - theta1 "
            "- phase_shift) / x, so the KVL cycle constraint reads sum_l C_lk * (x_l "
            "* P_l + phase_shift_l) = 0 (in rad). This is the negative of the angle "
            "convention in Verboomen 2008 (= -alpha_Verboomen); do not flip the sign "
            "towards the paper or LOPF will diverge from `pf`/`lpf` (issue #1220). "
            "When `phase_shift_min < phase_shift_max` the shift becomes a "
            "per-snapshot decision variable instead and `phase_shift` is ignored. "
            "[Degrees] A static scalar, or a per-timestep series with one value per "
            "timestep."
        ),
        json_schema_extra={"registry_default": 0},
    )
    phase_shift_min: float | None = Field(
        default=None,
        description=(
            "Lower bound (degrees) for the per-snapshot phase shift. When "
            "`phase_shift_min < phase_shift_max` the shift is optimised as a decision "
            "variable bounded by `phase_shift_min`/`phase_shift_max` (e.g. a "
            "phase-shifting transformer whose tap the TSO optimises); otherwise the "
            "shift is fixed to `phase_shift`. [Degrees]"
        ),
        json_schema_extra={"registry_default": 0},
    )
    phase_shift_max: float | None = Field(
        default=None,
        description=(
            "Upper bound (degrees) for the per-snapshot phase shift. See "
            "`phase_shift_min`. [Degrees]"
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
        description="Build year of transformer. [year]",
        json_schema_extra={"registry_default": 0},
    )
    lifetime: ExtendedFloat | None = Field(
        default=None,
        description="Lifetime of transformer. [years]",
        json_schema_extra={"registry_default": "Infinity"},
    )
    v_ang_min: ExtendedFloat | None = Field(
        default=None,
        description=(
            "Minimum voltage angle difference across the transformer.Placeholder "
            "attribute not currently used. [Degrees]"
        ),
        json_schema_extra={"registry_default": "-Infinity"},
    )
    v_ang_max: ExtendedFloat | None = Field(
        default=None,
        description=(
            "Maximum voltage angle difference across the transformer.Placeholder "
            "attribute not currently used. [Degrees]"
        ),
        json_schema_extra={"registry_default": "Infinity"},
    )

    @classmethod
    def list_name(cls) -> str:
        return "transformers"
