# GENERATED FILE -- DO NOT EDIT.
# Projected from the component registry by backend/ci_scripts/generate_pydantic_models.py.
# Registry source: PyPSA/PyPSA v1.3.0
# Registry hash: sha256:a5b713cf40e585be2f79b01427b6ca471eed4a394708dcc0f30e86e69c81d8bb
# Regenerate with `make models`; CI runs `make models-check`.

"""Line component model (input fields only)."""

from collections.abc import Mapping, Sequence
from typing import ClassVar, Literal

from pydantic import ConfigDict, Field
from tz_ps_models import ComponentModel, ExtendedFloat


class Line(ComponentModel):
    """Line write model; exact validation happens server-side against the registry."""

    model_config = ConfigDict(extra="forbid", validate_assignment=True)

    series_fields: ClassVar[frozenset[str]] = frozenset({"s_max_pu"})

    curve_fields: ClassVar[frozenset[str]] = frozenset({"capital_cost"})

    name: str = Field(
        description="Unique name",
    )
    component_type: Literal["Line"] = "Line"
    bus0: str = Field(
        description="Name of origin bus to which branch is attached.",
    )
    bus1: str = Field(
        description="Name of destination bus to which branch is attached.",
    )
    type: str | None = Field(
        default=None,
        description=(
            'Name of line standard type. If this is not an empty string "", the line '
            "standard type impedance parameters are multiplied with the `length` and "
            "divided/multiplied by `num_parallel` to compute `x`, `r`, etc. This will "
            "override any values set in `r`, `x`, and `b`. If the string is empty, "
            "values manually provided for `r`, `x`, etc. are taken."
        ),
    )
    x: float | None = Field(
        default=None,
        description=(
            "Series reactance, must be non-zero for AC branch for linearised power "
            "flow equations. If the line has series inductance $L$ in Henries then $x "
            "= 2\\\\pi f L$ where $f$ is the frequency in Hertz. Series impedance $z = "
            "r + jx$ must be non-zero for non-linear power flow calculations. Ignored "
            "if `type` defined. [Ohm]"
        ),
        json_schema_extra={"registry_default": 0},
    )
    r: float | None = Field(
        default=None,
        description=(
            "Series resistance, must be non-zero for DC branch for linearised power "
            "flow equations. Series impedance $z = r + jx$ must be non-zero for the "
            "non-linear power flow. Ignored if `type` defined. [Ohm]"
        ),
        json_schema_extra={"registry_default": 0},
    )
    g: float | None = Field(
        default=None,
        description="Shunt conductivity. Shunt admittance is $y = g + jb$. [Siemens]",
        json_schema_extra={"registry_default": 0},
    )
    b: float | None = Field(
        default=None,
        description=(
            "Shunt susceptance. If the line has shunt capacitance $C$ in Farads then "
            "$b = 2\\\\pi f C$ where $f$ is the frequency in Hertz. Shunt admittance is "
            "$y = g + jb$. Ignored if `type` defined. [Siemens]"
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
            "Modular unit size of line expansion of `s_nom` (e.g. fixed rating of "
            "added circuit). Introduces integer variables. [MVA]"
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
            "The maximum allowed absolute apparent power flow per unit of `s_nom` for "
            "the optimisation (e.g. can set `s_max_pu<1` to approximate $N-1$ "
            "contingency factor, or can be time-varying to represent "
            "weather-dependent dynamic line rating for overhead lines). [per unit] A "
            "static scalar, or a per-timestep series with one value per timestep."
        ),
        json_schema_extra={"registry_default": 1},
    )
    capital_cost: float | Mapping[float, float] | None = Field(
        default=None,
        description=(
            "Fixed period costs of extending `s_nom` by 1 MVA (e.g. annuitized "
            "investment costs). Used directly unless `overnight_cost` is specified. "
            "Any `length` factor must already be included. [currency/MVA]"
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
            "Fixed period operation and maintenance cost per MVA, added to annuitized "
            "investment cost. [currency/MVA]"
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
        description="Build year of line. [year]",
        json_schema_extra={"registry_default": 0},
    )
    lifetime: ExtendedFloat | None = Field(
        default=None,
        description="Lifetime of line. [years]",
        json_schema_extra={"registry_default": "Infinity"},
    )
    length: float | None = Field(
        default=None,
        description=(
            "Length of line used when `type` is set. Also useful for calculating "
            "`capital_cost`. [km]"
        ),
        json_schema_extra={"registry_default": 0},
    )
    carrier: str | None = Field(
        default=None,
        description='Type of current. "AC" is the only valid value for lines.',
    )
    terrain_factor: float | None = Field(
        default=None,
        description=(
            "Terrain factor for increasing `length` for `capital_cost` calculation. [per unit]"
        ),
        json_schema_extra={"registry_default": 1},
    )
    num_parallel: float | None = Field(
        default=None,
        description=(
            "When `type` is set, this is the number of parallel circuits. Can also be "
            'fractional. If `type` is empty "" this value is ignored.'
        ),
        json_schema_extra={"registry_default": 1},
    )
    v_ang_min: ExtendedFloat | None = Field(
        default=None,
        description=(
            "Minimum voltage angle difference across the line.  Placeholder attribute "
            "not currently used. [degrees]"
        ),
        json_schema_extra={"registry_default": "-Infinity"},
    )
    v_ang_max: ExtendedFloat | None = Field(
        default=None,
        description=(
            "Maximum voltage angle difference across the line. Placeholder attribute "
            "not currently used. [degrees]"
        ),
        json_schema_extra={"registry_default": "Infinity"},
    )

    @classmethod
    def list_name(cls) -> str:
        return "lines"
