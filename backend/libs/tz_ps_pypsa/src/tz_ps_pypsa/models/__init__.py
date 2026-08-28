# GENERATED FILE -- DO NOT EDIT.
# Projected from the component registry by backend/ci_scripts/generate_pydantic_models.py.
# Registry source: PyPSA/PyPSA v1.2.4
# Registry hash: sha256:4963ba2754dc88013c08d145cae3a9767e804fc80a0a3d9ff18f344251f7ba9c
# Regenerate with `make models`; CI runs `make models-check`.

"""Generated component models and their discriminated union."""

from __future__ import annotations

from typing import Annotated, Any, TypeAlias

from pydantic import Field, TypeAdapter
from tz_ps_models import ComponentModel, ComponentType
from tz_ps_models.parameter import ParameterType, ValueType

from tz_ps_pypsa._constants import FRAMEWORK_NAME
from tz_ps_pypsa.models.bus import Bus
from tz_ps_pypsa.models.carrier import Carrier
from tz_ps_pypsa.models.generator import Generator
from tz_ps_pypsa.models.global_constraint import GlobalConstraint
from tz_ps_pypsa.models.line import Line
from tz_ps_pypsa.models.line_type import LineType
from tz_ps_pypsa.models.link import Link
from tz_ps_pypsa.models.load import Load
from tz_ps_pypsa.models.process import Process
from tz_ps_pypsa.models.shape import Shape
from tz_ps_pypsa.models.shunt_impedance import ShuntImpedance
from tz_ps_pypsa.models.storage_unit import StorageUnit
from tz_ps_pypsa.models.store import Store
from tz_ps_pypsa.models.transformer import Transformer
from tz_ps_pypsa.models.transformer_type import TransformerType

Component: TypeAlias = Annotated[
    Bus
    | Carrier
    | Generator
    | GlobalConstraint
    | Line
    | LineType
    | Link
    | Load
    | Process
    | Shape
    | ShuntImpedance
    | StorageUnit
    | Store
    | Transformer
    | TransformerType,
    Field(discriminator="component_type"),
]
"""Any component write model, discriminated on `component_type`."""

_COMPONENT_ADAPTER: TypeAdapter[Component] = TypeAdapter(Component)


def create_component(metadata: dict[str, Any]) -> ComponentModel:
    """Factory method to make a typed PyPSA Component."""
    return _COMPONENT_ADAPTER.validate_python(metadata)


component_types = (
    ComponentType(
        name="Bus",
        framework_name=FRAMEWORK_NAME,
        list_name="buses",
        description="Fundamental node where all components attach.",  # noqa: E501
        parameter_types=(
            ParameterType(
                name="v_nom",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="V Nom",
                description="Nominal voltage [kV]",
                supports_series=False,
                requires_series=False,
                is_output_field=False,
            ),
            ParameterType(
                name="type",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.STRING,
                display_name="Type",
                description="Placeholder for bus type. Not implemented.",
                supports_series=False,
                requires_series=False,
                is_output_field=False,
            ),
            ParameterType(
                name="x",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="X",
                description=(
                    "Longitude; the Spatial Reference System Identifier (SRID) is set in `n.srid`."
                ),
                supports_series=False,
                requires_series=False,
                is_output_field=False,
            ),
            ParameterType(
                name="y",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="Y",
                description=(
                    "Latitude; the Spatial Reference System Identifier (SRID) is set in `n.srid`."
                ),
                supports_series=False,
                requires_series=False,
                is_output_field=False,
            ),
            ParameterType(
                name="carrier",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.STRING,
                display_name="Carrier",
                description='Carrier, such as "AC", "DC", "heat" or "gas".',
                supports_series=False,
                requires_series=False,
                is_output_field=False,
            ),
            ParameterType(
                name="unit",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.STRING,
                display_name="Unit",
                description=(
                    'Unit of the bus\' carrier if the implicitly assumed unit ("MW") '
                    'is inappropriate (e.g. "t/h"). Only descriptive. Does not '
                    "influence any PyPSA functions."
                ),
                supports_series=False,
                requires_series=False,
                is_output_field=False,
            ),
            ParameterType(
                name="location",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.STRING,
                display_name="Location",
                description=(
                    "Location of the bus. Does not influence the optimisation model "
                    "but can be used for aggregation with `n.statistics`."
                ),
                supports_series=False,
                requires_series=False,
                is_output_field=False,
            ),
            ParameterType(
                name="v_mag_pu_set",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="V Mag Pu Set",
                description=(
                    "Voltage magnitude set point, per unit of `v_nom`. [per unit] A "
                    "static scalar, or a per-timestep series with one value per "
                    "timestep."
                ),
                supports_series=True,
                requires_series=False,
                is_output_field=False,
            ),
            ParameterType(
                name="v_mag_pu_min",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="V Mag Pu Min",
                description=(
                    "Minimum desired voltage, per unit of `v_nom`. Placeholder "
                    "attribute not currently used by any functions. [per unit]"
                ),
                supports_series=False,
                requires_series=False,
                is_output_field=False,
            ),
            ParameterType(
                name="v_mag_pu_max",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="V Mag Pu Max",
                description=(
                    "Maximum desired voltage, per unit of `v_nom`.  Placeholder "
                    "attribute not currently used by any functions. [per unit]"
                ),
                supports_series=False,
                requires_series=False,
                is_output_field=False,
            ),
            ParameterType(
                name="control",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.STRING,
                display_name="Control",
                description=(
                    'P,Q,V control strategy for power flow, must be "PQ", "PV" or '
                    '"Slack". Note that this attribute is an output inherited from '
                    "the controls of the generators attached to the bus. Do not set "
                    "by hand."
                ),
                supports_series=False,
                requires_series=False,
                is_output_field=True,
            ),
            ParameterType(
                name="generator",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.STRING,
                display_name="Generator",
                description="Name of slack generator attached to slack bus.",
                supports_series=False,
                requires_series=False,
                is_output_field=True,
            ),
            ParameterType(
                name="sub_network",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.STRING,
                display_name="Sub Network",
                description=(
                    "Name of connected sub-network to which bus belongs. This "
                    "attribute is set by `n.determine_network_topology()`. Do not set "
                    "by hand."
                ),
                supports_series=False,
                requires_series=False,
                is_output_field=True,
            ),
            ParameterType(
                name="p",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="P",
                description="active power at bus (positive if net generation at bus) [MW]",
                supports_series=True,
                requires_series=True,
                is_output_field=True,
            ),
            ParameterType(
                name="q",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="Q",
                description="reactive power (positive if net generation at bus) [MVar]",
                supports_series=True,
                requires_series=True,
                is_output_field=True,
            ),
            ParameterType(
                name="v_mag_pu",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="V Mag Pu",
                description="Voltage magnitude, per unit of `v_nom` [per unit]",
                supports_series=True,
                requires_series=True,
                is_output_field=True,
            ),
            ParameterType(
                name="v_ang",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="V Ang",
                description="Voltage angle [radians]",
                supports_series=True,
                requires_series=True,
                is_output_field=True,
            ),
            ParameterType(
                name="marginal_price",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="Marginal Price",
                description="Shadow price from energy balance constraint [currency/MWh]",
                supports_series=True,
                requires_series=True,
                is_output_field=True,
            ),
        ),
    ),
    ComponentType(
        name="Carrier",
        framework_name=FRAMEWORK_NAME,
        list_name="carriers",
        description='Energy carriers of buses (e.g. "AC" for alternating current, "DC" for direct current, "hydrogen", or "heat") or technologies of other components (e.g. "wind", "gas turbine", "electrolyser", or "heat pump")',  # noqa: E501
        parameter_types=(
            ParameterType(
                name="co2_emissions",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="Co2 Emissions",
                description=(
                    "Emissions in tCO~2~ per MWh of primary energy (e.g. methane has "
                    "0.2 tCO~2~/MWh~thermal~). [tonnes/MWh]"
                ),
                supports_series=False,
                requires_series=False,
                is_output_field=False,
            ),
            ParameterType(
                name="color",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.STRING,
                display_name="Color",
                description=(
                    "Color for plotting (e.g. `matplotlib` [named "
                    "colors](https://matplotlib.org/stable/gallery/color/named_colors.html) "
                    'or hexadecimal color codes like "#AB9812")'
                ),
                supports_series=False,
                requires_series=False,
                is_output_field=False,
            ),
            ParameterType(
                name="nice_name",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.STRING,
                display_name="Nice Name",
                description=(
                    "Descriptive name for statistics and visualisations (e.g. "
                    '"Natural Gas" for carrier `gas`)'
                ),
                supports_series=False,
                requires_series=False,
                is_output_field=False,
            ),
            ParameterType(
                name="max_growth",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="Max Growth",
                description="Maximum new installed capacity per investment period [MW]",
                supports_series=False,
                requires_series=False,
                is_output_field=False,
            ),
            ParameterType(
                name="max_relative_growth",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="Max Relative Growth",
                description=(
                    "Maximum capacity ratio for new installed capacity per investment period [nan]"
                ),
                supports_series=False,
                requires_series=False,
                is_output_field=False,
            ),
        ),
    ),
    ComponentType(
        name="Generator",
        framework_name=FRAMEWORK_NAME,
        list_name="generators",
        description="Power generator for the bus carrier it attaches to.",  # noqa: E501
        parameter_types=(
            ParameterType(
                name="bus",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.STRING,
                display_name="Bus",
                description="Name of bus to which generator is attached",
                supports_series=False,
                requires_series=False,
                is_output_field=False,
            ),
            ParameterType(
                name="control",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.STRING,
                display_name="Control",
                description=(
                    'P,Q,V control strategy for power flow, must be "PQ", "PV" or '
                    '"Slack". Only relevant for "AC" and "DC" buses.'
                ),
                supports_series=False,
                requires_series=False,
                is_output_field=False,
            ),
            ParameterType(
                name="type",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.STRING,
                display_name="Type",
                description="Placeholder for generator type. Not implemented.",
                supports_series=False,
                requires_series=False,
                is_output_field=False,
            ),
            ParameterType(
                name="p_nom",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="P Nom",
                description=(
                    "Nominal power for limits  on `p` in optimization. Ignored if "
                    "`p_nom_extendable=True`. [MW]"
                ),
                supports_series=False,
                requires_series=False,
                is_output_field=False,
            ),
            ParameterType(
                name="p_nom_mod",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="P Nom Mod",
                description=(
                    "Nominal power of the generator module (e.g. fixed unit size of a "
                    "nuclear power plant). Introduces integer variables if set. [MW]"
                ),
                supports_series=False,
                requires_series=False,
                is_output_field=False,
            ),
            ParameterType(
                name="p_nom_extendable",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.BOOL,
                display_name="P Nom Extendable",
                description=("Switch to allow capacity `p_nom` to be extended in optimization."),
                supports_series=False,
                requires_series=False,
                is_output_field=False,
            ),
            ParameterType(
                name="p_nom_min",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="P Nom Min",
                description=(
                    "If `p_nom` is extendable in optimization, set its minimum value. [MW]"
                ),
                supports_series=False,
                requires_series=False,
                is_output_field=False,
            ),
            ParameterType(
                name="p_nom_max",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="P Nom Max",
                description=(
                    "If `p_nom` is extendable in optimization, set its maximum value "
                    "(e.g. limited by technical potential). [MW]"
                ),
                supports_series=False,
                requires_series=False,
                is_output_field=False,
            ),
            ParameterType(
                name="p_nom_set",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="P Nom Set",
                description="If `p_nom` is extendable in optimization, set its value. [MW]",
                supports_series=False,
                requires_series=False,
                is_output_field=False,
            ),
            ParameterType(
                name="p_min_pu",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="P Min Pu",
                description=(
                    "The minimum output for each snapshot per unit of `p_nom` for the "
                    "optimization (e.g. a minimal dispatch level for conventional "
                    "power plants). Note that if `committable=False` and "
                    "`p_min_pu>0`, this represents a must-run condition. [per unit] A "
                    "static scalar, or a per-timestep series with one value per "
                    "timestep."
                ),
                supports_series=True,
                requires_series=False,
                is_output_field=False,
            ),
            ParameterType(
                name="p_max_pu",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="P Max Pu",
                description=(
                    "The maximum output for each snapshot per unit of `p_nom` for the "
                    "optimization (e.g. changing availability of renewable generators "
                    "due to weather conditions or a de-rating of conventional power "
                    "plants). [per unit] A static scalar, or a per-timestep series "
                    "with one value per timestep."
                ),
                supports_series=True,
                requires_series=False,
                is_output_field=False,
            ),
            ParameterType(
                name="p_set",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="P Set",
                description=(
                    "Active power set point (for optimisation and power flow) [MW] A "
                    "static scalar, or a per-timestep series with one value per "
                    "timestep."
                ),
                supports_series=True,
                requires_series=False,
                is_output_field=False,
            ),
            ParameterType(
                name="p_init",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="P Init",
                description=(
                    "Active power used as a starting point for limiting the ramp in "
                    "the very first snapshot (for optimisation) [MW]"
                ),
                supports_series=False,
                requires_series=False,
                is_output_field=False,
            ),
            ParameterType(
                name="e_sum_min",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="E Sum Min",
                description=(
                    "The minimum total energy produced during a single optimization horizon. [MWh]"
                ),
                supports_series=False,
                requires_series=False,
                is_output_field=False,
            ),
            ParameterType(
                name="e_sum_max",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="E Sum Max",
                description=(
                    "The maximum total energy produced during a single optimization horizon. [MWh]"
                ),
                supports_series=False,
                requires_series=False,
                is_output_field=False,
            ),
            ParameterType(
                name="q_set",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="Q Set",
                description=(
                    "Reactive power set point (for power flow) [MVar] A static "
                    "scalar, or a per-timestep series with one value per timestep."
                ),
                supports_series=True,
                requires_series=False,
                is_output_field=False,
            ),
            ParameterType(
                name="sign",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="Sign",
                description=(
                    "Sign denoting the orientation of the dispatch variable (e.g. "
                    "positive for generation, negative for consumption)."
                ),
                supports_series=False,
                requires_series=False,
                is_output_field=False,
            ),
            ParameterType(
                name="carrier",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.STRING,
                display_name="Carrier",
                description=(
                    "Prime mover energy carrier (e.g. coal, gas, wind, solar); "
                    "required for global constraints on primary energy in "
                    "optimisation"
                ),
                supports_series=False,
                requires_series=False,
                is_output_field=False,
            ),
            ParameterType(
                name="marginal_cost",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="Marginal Cost",
                description=(
                    "Marginal cost of production of 1 MWh. [currency/MWh] A static "
                    "scalar, or a per-timestep series with one value per timestep."
                ),
                supports_series=True,
                requires_series=False,
                is_output_field=False,
            ),
            ParameterType(
                name="marginal_cost_quadratic",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="Marginal Cost Quadratic",
                description=(
                    "Quadratic marginal cost of production of 1 MWh. [currency/MWh] A "
                    "static scalar, or a per-timestep series with one value per "
                    "timestep."
                ),
                supports_series=True,
                requires_series=False,
                is_output_field=False,
            ),
            ParameterType(
                name="active",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.BOOL,
                display_name="Active",
                description="Whether to consider the component in optimization or not",
                supports_series=False,
                requires_series=False,
                is_output_field=False,
            ),
            ParameterType(
                name="build_year",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.INT,
                display_name="Build Year",
                description="Build year of the generator. [year]",
                supports_series=False,
                requires_series=False,
                is_output_field=False,
            ),
            ParameterType(
                name="lifetime",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="Lifetime",
                description="Lifetime of the generator. [years]",
                supports_series=False,
                requires_series=False,
                is_output_field=False,
            ),
            ParameterType(
                name="capital_cost",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="Capital Cost",
                description=(
                    "Fixed period costs of extending `p_nom` by 1 MW (e.g. annuitized "
                    "investment costs). Used directly in optimization unless "
                    "`overnight_cost` is specified. [currency/MW]"
                ),
                supports_series=False,
                requires_series=False,
                is_output_field=False,
            ),
            ParameterType(
                name="overnight_cost",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="Overnight Cost",
                description=(
                    "Overnight (upfront) investment cost per MW. If specified, PyPSA "
                    "calculates annuity using `discount_rate` and `lifetime`. Takes "
                    "precedence over `capital_cost`. [currency/MW]"
                ),
                supports_series=False,
                requires_series=False,
                is_output_field=False,
            ),
            ParameterType(
                name="discount_rate",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="Discount Rate",
                description=(
                    "Discount rate for annuity calculation when using "
                    "`overnight_cost`. Supports 0% rate (simple depreciation). [per "
                    "unit]"
                ),
                supports_series=False,
                requires_series=False,
                is_output_field=False,
            ),
            ParameterType(
                name="fom_cost",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="Fom Cost",
                description=(
                    "Fixed period operation and maintenance costs per MW, added to "
                    "annuitized investment cost. [currency/MW]"
                ),
                supports_series=False,
                requires_series=False,
                is_output_field=False,
            ),
            ParameterType(
                name="efficiency",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="Efficiency",
                description=(
                    "Ratio output and primary energy carrier input (e.g. 0.4 "
                    "MWh~elec~/MWh~fuel~). This is required for global constraints on "
                    "primary energy in optimization. [per unit] A static scalar, or a "
                    "per-timestep series with one value per timestep."
                ),
                supports_series=True,
                requires_series=False,
                is_output_field=False,
            ),
            ParameterType(
                name="committable",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.BOOL,
                display_name="Committable",
                description="Apply unit commitment constraints.",
                supports_series=False,
                requires_series=False,
                is_output_field=False,
            ),
            ParameterType(
                name="start_up_cost",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="Start Up Cost",
                description=(
                    "Cost to start up the generator. Only used if `committable=True`. [currency]"
                ),
                supports_series=False,
                requires_series=False,
                is_output_field=False,
            ),
            ParameterType(
                name="shut_down_cost",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="Shut Down Cost",
                description=(
                    "Cost to shut down the generator. Only used if `committable=True`. [currency]"
                ),
                supports_series=False,
                requires_series=False,
                is_output_field=False,
            ),
            ParameterType(
                name="stand_by_cost",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="Stand By Cost",
                description=(
                    "Stand-by cost for running the generator. This cost is incurred "
                    "whenever the status is 1 (including when the dispatch decision "
                    "is zero). [currency/h] A static scalar, or a per-timestep series "
                    "with one value per timestep."
                ),
                supports_series=True,
                requires_series=False,
                is_output_field=False,
            ),
            ParameterType(
                name="min_up_time",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.INT,
                display_name="Min Up Time",
                description=(
                    "Minimum number of snapshots for status to be 1. Only used if "
                    "`committable=True`. Does not consider snapshot weightings. "
                    "[snapshots]"
                ),
                supports_series=False,
                requires_series=False,
                is_output_field=False,
            ),
            ParameterType(
                name="min_down_time",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.INT,
                display_name="Min Down Time",
                description=(
                    "Minimum number of snapshots for status to be 0. Only used if "
                    "`committable=True`. Does not consider snapshot weightings. "
                    "[snapshots]"
                ),
                supports_series=False,
                requires_series=False,
                is_output_field=False,
            ),
            ParameterType(
                name="up_time_before",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.INT,
                display_name="Up Time Before",
                description=(
                    "Number of snapshots that the generator was online before "
                    "`n.snapshots` start. Only used if `committable=True` and "
                    "`min_up_time>0`. Does not consider snapshot weightings. "
                    "[snapshots]"
                ),
                supports_series=False,
                requires_series=False,
                is_output_field=False,
            ),
            ParameterType(
                name="down_time_before",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.INT,
                display_name="Down Time Before",
                description=(
                    "Number of snapshots that the generator was offline before "
                    "`n.snapshots` start. Only used if `committable=True` and "
                    "`min_down_time>0`. Does not consider snapshot weightings. "
                    "[snapshots]"
                ),
                supports_series=False,
                requires_series=False,
                is_output_field=False,
            ),
            ParameterType(
                name="ramp_limit_up",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="Ramp Limit Up",
                description=(
                    "Maximum active power increase from one snapshot to the next, per "
                    "unit of the nominal power. Ignored if NaN. Does not consider "
                    "snapshot weightings. [per unit] A static scalar, or a "
                    "per-timestep series with one value per timestep."
                ),
                supports_series=True,
                requires_series=False,
                is_output_field=False,
            ),
            ParameterType(
                name="ramp_limit_down",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="Ramp Limit Down",
                description=(
                    "Maximum active power decrease from one snapshot to the next, per "
                    "unit of the nominal power. Ignored if NaN. Does not consider "
                    "snapshot weightings. [per unit] A static scalar, or a "
                    "per-timestep series with one value per timestep."
                ),
                supports_series=True,
                requires_series=False,
                is_output_field=False,
            ),
            ParameterType(
                name="ramp_limit_start_up",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="Ramp Limit Start Up",
                description=(
                    "Maximum active power increase at start up, per unit of the "
                    "nominal power. Only used if `committable=True`. Ignored if NaN. "
                    "[per unit]"
                ),
                supports_series=False,
                requires_series=False,
                is_output_field=False,
            ),
            ParameterType(
                name="ramp_limit_shut_down",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="Ramp Limit Shut Down",
                description=(
                    "Maximum active power decrease at shut down, per unit of the "
                    "nominal power. Only used if `committable=True`. Ignored if NaN. "
                    "[per unit]"
                ),
                supports_series=False,
                requires_series=False,
                is_output_field=False,
            ),
            ParameterType(
                name="weight",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="Weight",
                description="Weighting of a generator. Only used for network clustering.",
                supports_series=False,
                requires_series=False,
                is_output_field=False,
            ),
            ParameterType(
                name="p",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="P",
                description="Active power at bus (positive if net generation) [MW]",
                supports_series=True,
                requires_series=True,
                is_output_field=True,
            ),
            ParameterType(
                name="q",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="Q",
                description="Reactive power (positive if net generation) [MVar]",
                supports_series=True,
                requires_series=True,
                is_output_field=True,
            ),
            ParameterType(
                name="p_nom_opt",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="P Nom Opt",
                description="Optimised nominal capacity. [MW]",
                supports_series=False,
                requires_series=False,
                is_output_field=True,
            ),
            ParameterType(
                name="status",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="Status",
                description=(
                    "Status in the snapshot (1 is on, 0 is off). Only returned if "
                    "`committable=True`."
                ),
                supports_series=True,
                requires_series=True,
                is_output_field=True,
            ),
            ParameterType(
                name="start_up",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="Start Up",
                description=(
                    "Whether the unit was started in the snapshot (1 is yes, 0 is "
                    "no). Only returned if `committable=True`."
                ),
                supports_series=True,
                requires_series=True,
                is_output_field=True,
            ),
            ParameterType(
                name="shut_down",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="Shut Down",
                description=(
                    "Whether the unit was shut down in the snapshot (1 is yes, 0 is "
                    "no).  Only returned if `committable=True`."
                ),
                supports_series=True,
                requires_series=True,
                is_output_field=True,
            ),
            ParameterType(
                name="mu_upper",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="Mu Upper",
                description="Shadow price of upper `p_nom` limit [currency/MWh]",
                supports_series=True,
                requires_series=True,
                is_output_field=True,
            ),
            ParameterType(
                name="mu_lower",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="Mu Lower",
                description="Shadow price of lower `p_nom` limit [currency/MWh]",
                supports_series=True,
                requires_series=True,
                is_output_field=True,
            ),
            ParameterType(
                name="mu_p_set",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="Mu P Set",
                description="Shadow price of fixed power generation `p_set` [currency/MWh]",
                supports_series=True,
                requires_series=True,
                is_output_field=True,
            ),
            ParameterType(
                name="mu_ramp_limit_up",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="Mu Ramp Limit Up",
                description="Shadow price of upper ramp up limit [currency/MWh]",
                supports_series=True,
                requires_series=True,
                is_output_field=True,
            ),
            ParameterType(
                name="mu_ramp_limit_down",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="Mu Ramp Limit Down",
                description="Shadow price of lower ramp down limit [currency/MWh]",
                supports_series=True,
                requires_series=True,
                is_output_field=True,
            ),
        ),
    ),
    ComponentType(
        name="GlobalConstraint",
        framework_name=FRAMEWORK_NAME,
        list_name="global_constraints",
        description="Constraints in the optimisation problem that apply to multiple components at once.",  # noqa: E501
        parameter_types=(
            ParameterType(
                name="type",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.STRING,
                display_name="Type",
                description=(
                    'Type of constraint (e.g. "primary energy", '
                    '"tech_capacity_expansion_limit", "operational_limit", '
                    '"transmission_volume_expansion_limit", '
                    '"transmission_expansion_cost_limit")'
                ),
                supports_series=False,
                requires_series=False,
                is_output_field=False,
            ),
            ParameterType(
                name="investment_period",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="Investment Period",
                description=(
                    "Investment period for which the constraint is applied. If not "
                    "specified, the constraint is applied to all investment periods "
                    "together."
                ),
                supports_series=False,
                requires_series=False,
                is_output_field=False,
            ),
            ParameterType(
                name="bus",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.STRING,
                display_name="Bus",
                description=(
                    "Bus to which the global constraint applies. Only relevant for "
                    '`type="tech_expansion_limit". If not specified, the constraint '
                    "applies to all buses."
                ),
                supports_series=False,
                requires_series=False,
                is_output_field=False,
            ),
            ParameterType(
                name="carrier_attribute",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.STRING,
                display_name="Carrier Attribute",
                description=(
                    "If the global constraint is connected with a carrier, name the "
                    "associated carrier attribute. This must appear as a column in "
                    "`n.carriers`."
                ),
                supports_series=False,
                requires_series=False,
                is_output_field=False,
            ),
            ParameterType(
                name="sense",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.STRING,
                display_name="Sense",
                description="Constraint sense; must be one of <=, == or >=",
                supports_series=False,
                requires_series=False,
                is_output_field=False,
            ),
            ParameterType(
                name="constant",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="Constant",
                description=(
                    "Constant for right-hand-side of constraint for optimisation "
                    "period. For a CO~2~ constraint, this would be tonnes of CO~2~."
                ),
                supports_series=False,
                requires_series=False,
                is_output_field=False,
            ),
            ParameterType(
                name="mu",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="Mu",
                description="Shadow price of global constraint [currency/constant]",
                supports_series=False,
                requires_series=False,
                is_output_field=True,
            ),
        ),
    ),
    ComponentType(
        name="Line",
        framework_name=FRAMEWORK_NAME,
        list_name="lines",
        description="Lines include distribution and transmission lines, overhead lines and cables.",  # noqa: E501
        parameter_types=(
            ParameterType(
                name="bus0",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.STRING,
                display_name="Bus0",
                description="Name of origin bus to which branch is attached.",
                supports_series=False,
                requires_series=False,
                is_output_field=False,
            ),
            ParameterType(
                name="bus1",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.STRING,
                display_name="Bus1",
                description="Name of destination bus to which branch is attached.",
                supports_series=False,
                requires_series=False,
                is_output_field=False,
            ),
            ParameterType(
                name="type",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.STRING,
                display_name="Type",
                description=(
                    'Name of line standard type. If this is not an empty string "", '
                    "the line standard type impedance parameters are multiplied with "
                    "the `length` and divided/multiplied by `num_parallel` to compute "
                    "`x`, `r`, etc. This will override any values set in `r`, `x, and "
                    "`b`. If the string is empty, values manually provided for `r`, "
                    "`x`, etc. are taken."
                ),
                supports_series=False,
                requires_series=False,
                is_output_field=False,
            ),
            ParameterType(
                name="x",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="X",
                description=(
                    "Series reactance, must be non-zero for AC branch for linearised "
                    "power flow equations. If the line has series inductance $L$ in "
                    "Henries then $x = 2\\\\pi f L$ where $f$ is the frequency in "
                    "Hertz. Series impedance $z = r + jx$ must be non-zero for "
                    "non-linear power flow calculations. Ignored if `type` defined. "
                    "[Ohm]"
                ),
                supports_series=False,
                requires_series=False,
                is_output_field=False,
            ),
            ParameterType(
                name="r",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="R",
                description=(
                    "Series resistance, must be non-zero for DC branch for linearised "
                    "power flow equations. Series impedance $z = r + jx$ must be "
                    "non-zero for the non-linear power flow. Ignored if `type` "
                    "defined. [Ohm]"
                ),
                supports_series=False,
                requires_series=False,
                is_output_field=False,
            ),
            ParameterType(
                name="g",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="G",
                description=("Shunt conductivity. Shunt admittance is $y = g + jb$. [Siemens]"),
                supports_series=False,
                requires_series=False,
                is_output_field=False,
            ),
            ParameterType(
                name="b",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="B",
                description=(
                    "Shunt susceptance. If the line has shunt capacitance $C$ in "
                    "Farads then $b = 2\\\\pi f C$ where $f$ is the frequency in Hertz. "
                    "Shunt admittance is $y = g + jb$. Ignored if `type` defined. "
                    "[Siemens]"
                ),
                supports_series=False,
                requires_series=False,
                is_output_field=False,
            ),
            ParameterType(
                name="s_nom",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="S Nom",
                description=(
                    "Limit of apparent power which can pass through branch in either "
                    "direction. Ignored if `s_nom_extendable=True`. [MVA]"
                ),
                supports_series=False,
                requires_series=False,
                is_output_field=False,
            ),
            ParameterType(
                name="s_nom_mod",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="S Nom Mod",
                description=(
                    "Modular unit size of line expansion of `s_nom` (e.g. fixed "
                    "rating of added circuit). Introduces integer variables. [MVA]"
                ),
                supports_series=False,
                requires_series=False,
                is_output_field=False,
            ),
            ParameterType(
                name="s_nom_extendable",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.BOOL,
                display_name="S Nom Extendable",
                description=("Switch to allow capacity `s_nom` to be extended in optimisation."),
                supports_series=False,
                requires_series=False,
                is_output_field=False,
            ),
            ParameterType(
                name="s_nom_min",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="S Nom Min",
                description=(
                    "If `s_nom_extendable=True`, set the minimum value of `s_nom_opt`. [MVA]"
                ),
                supports_series=False,
                requires_series=False,
                is_output_field=False,
            ),
            ParameterType(
                name="s_nom_max",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="S Nom Max",
                description=(
                    "If `s_nom_extendable=True`, set the maximum value of `s_nom_opt`. [MVA]"
                ),
                supports_series=False,
                requires_series=False,
                is_output_field=False,
            ),
            ParameterType(
                name="s_nom_set",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="S Nom Set",
                description=(
                    "If `s_nom` is extendable in optimization, set the value of `s_nom_opt`. [MVA]"
                ),
                supports_series=False,
                requires_series=False,
                is_output_field=False,
            ),
            ParameterType(
                name="s_max_pu",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="S Max Pu",
                description=(
                    "The maximum allowed absolute apparent power flow per unit of "
                    "`s_nom` for the optimisation (e.g. can set `s_max_pu<1` to "
                    "approximate $N-1$ contingency factor, or can be time-varying to "
                    "represent weather-dependent dynamic line rating for overhead "
                    "lines). [per unit] A static scalar, or a per-timestep series "
                    "with one value per timestep."
                ),
                supports_series=True,
                requires_series=False,
                is_output_field=False,
            ),
            ParameterType(
                name="capital_cost",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="Capital Cost",
                description=(
                    "Fixed period costs of extending `s_nom` by 1 MVA (e.g. "
                    "annuitized investment costs). Used directly unless "
                    "`overnight_cost` is specified. Any `length` factor must already "
                    "be included. [currency/MVA]"
                ),
                supports_series=False,
                requires_series=False,
                is_output_field=False,
            ),
            ParameterType(
                name="overnight_cost",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="Overnight Cost",
                description=(
                    "Overnight (upfront) investment cost per MVA. If specified, PyPSA "
                    "calculates annuity using `discount_rate` and `lifetime`. Takes "
                    "precedence over `capital_cost`. [currency/MVA]"
                ),
                supports_series=False,
                requires_series=False,
                is_output_field=False,
            ),
            ParameterType(
                name="discount_rate",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="Discount Rate",
                description=(
                    "Discount rate for annuity calculation when using "
                    "`overnight_cost`. Supports 0% rate (simple depreciation). [per "
                    "unit]"
                ),
                supports_series=False,
                requires_series=False,
                is_output_field=False,
            ),
            ParameterType(
                name="fom_cost",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="Fom Cost",
                description=(
                    "Fixed period operation and maintenance cost per MVA, added to "
                    "annuitized investment cost. [currency/MVA]"
                ),
                supports_series=False,
                requires_series=False,
                is_output_field=False,
            ),
            ParameterType(
                name="active",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.BOOL,
                display_name="Active",
                description="Whether to consider the component in optimisation or not",
                supports_series=False,
                requires_series=False,
                is_output_field=False,
            ),
            ParameterType(
                name="build_year",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.INT,
                display_name="Build Year",
                description="Build year of line. [year]",
                supports_series=False,
                requires_series=False,
                is_output_field=False,
            ),
            ParameterType(
                name="lifetime",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="Lifetime",
                description="Lifetime of line. [years]",
                supports_series=False,
                requires_series=False,
                is_output_field=False,
            ),
            ParameterType(
                name="length",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="Length",
                description=(
                    "Length of line used when `type` is set. Also useful for "
                    "calculating `capital_cost`. [km]"
                ),
                supports_series=False,
                requires_series=False,
                is_output_field=False,
            ),
            ParameterType(
                name="carrier",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.STRING,
                display_name="Carrier",
                description='Type of current. "AC" is the only valid value for lines.',
                supports_series=False,
                requires_series=False,
                is_output_field=False,
            ),
            ParameterType(
                name="terrain_factor",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="Terrain Factor",
                description=(
                    "Terrain factor for increasing `length` for `capital_cost` "
                    "calculation. [per unit]"
                ),
                supports_series=False,
                requires_series=False,
                is_output_field=False,
            ),
            ParameterType(
                name="num_parallel",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="Num Parallel",
                description=(
                    "When `type` is set, this is the number of parallel circuits. Can "
                    'also be fractional. If `type` is empty "" this value is ignored.'
                ),
                supports_series=False,
                requires_series=False,
                is_output_field=False,
            ),
            ParameterType(
                name="v_ang_min",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="V Ang Min",
                description=(
                    "Minimum voltage angle difference across the line.  Placeholder "
                    "attribute not currently used. [degrees]"
                ),
                supports_series=False,
                requires_series=False,
                is_output_field=False,
            ),
            ParameterType(
                name="v_ang_max",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="V Ang Max",
                description=(
                    "Maximum voltage angle difference across the line. Placeholder "
                    "attribute not currently used. [degrees]"
                ),
                supports_series=False,
                requires_series=False,
                is_output_field=False,
            ),
            ParameterType(
                name="sub_network",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.STRING,
                display_name="Sub Network",
                description=(
                    "Name of sub-network to which lines belongs, as calculated by "
                    "`n.determine_network_topology()`. Do not set by hand."
                ),
                supports_series=False,
                requires_series=False,
                is_output_field=True,
            ),
            ParameterType(
                name="p0",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="P0",
                description=(
                    "Active power at `bus0` (positive if branch is withdrawing power "
                    "from `bus0`). [MW]"
                ),
                supports_series=True,
                requires_series=True,
                is_output_field=True,
            ),
            ParameterType(
                name="q0",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="Q0",
                description=(
                    "Reactive power at `bus0` (positive if branch is withdrawing "
                    "power from `bus0`). [MVar]"
                ),
                supports_series=True,
                requires_series=True,
                is_output_field=True,
            ),
            ParameterType(
                name="p1",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="P1",
                description=(
                    "Active power at `bus1` (positive if branch is withdrawing power "
                    "from `bus1`). [MW]"
                ),
                supports_series=True,
                requires_series=True,
                is_output_field=True,
            ),
            ParameterType(
                name="q1",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="Q1",
                description=(
                    "Reactive power at `bus1` (positive if branch is withdrawing "
                    "power from `bus1`). [MVar]"
                ),
                supports_series=True,
                requires_series=True,
                is_output_field=True,
            ),
            ParameterType(
                name="x_pu",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="X Pu",
                description=(
                    "Per unit series reactance calculated by "
                    "`n.calculate_dependent_values()` from `x` and `n.buses.v_nom`. "
                    "[per unit]"
                ),
                supports_series=False,
                requires_series=False,
                is_output_field=True,
            ),
            ParameterType(
                name="r_pu",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="R Pu",
                description=(
                    "Per unit series resistance calculated by "
                    "`n.calculate_dependent_values()` from `r` and `n.buses.v_nom`. "
                    "[per unit]"
                ),
                supports_series=False,
                requires_series=False,
                is_output_field=True,
            ),
            ParameterType(
                name="g_pu",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="G Pu",
                description=(
                    "Per unit shunt conductivity calculated by "
                    "`n.calculate_dependent_values()` from `g` and `n.buses.v_nom`. "
                    "[per unit]"
                ),
                supports_series=False,
                requires_series=False,
                is_output_field=True,
            ),
            ParameterType(
                name="b_pu",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="B Pu",
                description=(
                    "Per unit shunt susceptance calculated by "
                    "`n.calculate_dependent_values()` from `b` and `n.buses.v_nom`. "
                    "[per unit]"
                ),
                supports_series=False,
                requires_series=False,
                is_output_field=True,
            ),
            ParameterType(
                name="x_pu_eff",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="X Pu Eff",
                description=(
                    "Effective per unit series reactance for linear power flow, "
                    "calculated by `n.calculate_dependent_values()` from `x` and "
                    "`n.buses.v_nom` [per unit]"
                ),
                supports_series=False,
                requires_series=False,
                is_output_field=True,
            ),
            ParameterType(
                name="r_pu_eff",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="R Pu Eff",
                description=(
                    "Effective per unit series resistance for linear power flow, "
                    "calculated by `n.calculate_dependent_values()` from `r` and "
                    "`n.buses.v_nom` [per unit]"
                ),
                supports_series=False,
                requires_series=False,
                is_output_field=True,
            ),
            ParameterType(
                name="s_nom_opt",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="S Nom Opt",
                description="Optimised nominal capacity for apparent power. [MVA]",
                supports_series=False,
                requires_series=False,
                is_output_field=True,
            ),
            ParameterType(
                name="mu_lower",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="Mu Lower",
                description=(
                    "Shadow price of lower `s_nom` limit $-F \\\\leq f$. Always "
                    "non-negative. [currency/MVA]"
                ),
                supports_series=True,
                requires_series=True,
                is_output_field=True,
            ),
            ParameterType(
                name="mu_upper",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="Mu Upper",
                description=(
                    "Shadow price of upper `s_nom` limit $f \\\\leq F$. Always "
                    "non-negative. [currency/MVA]"
                ),
                supports_series=True,
                requires_series=True,
                is_output_field=True,
            ),
        ),
    ),
    ComponentType(
        name="LineType",
        framework_name=FRAMEWORK_NAME,
        list_name="line_types",
        description="Standard line types with per length values for impedances.",  # noqa: E501
        parameter_types=(
            ParameterType(
                name="f_nom",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="F Nom",
                description="Nominal frequency [Hz]",
                supports_series=False,
                requires_series=False,
                is_output_field=False,
            ),
            ParameterType(
                name="r_per_length",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="R Per Length",
                description="Series resistance per length [Ohm per km]",
                supports_series=False,
                requires_series=False,
                is_output_field=False,
            ),
            ParameterType(
                name="x_per_length",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="X Per Length",
                description="Series reactance per length [Ohm per km]",
                supports_series=False,
                requires_series=False,
                is_output_field=False,
            ),
            ParameterType(
                name="c_per_length",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="C Per Length",
                description="Shunt capacitance per length [nF per km]",
                supports_series=False,
                requires_series=False,
                is_output_field=False,
            ),
            ParameterType(
                name="i_nom",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="I Nom",
                description="Nominal current [kA]",
                supports_series=False,
                requires_series=False,
                is_output_field=False,
            ),
            ParameterType(
                name="mounting",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.STRING,
                display_name="Mounting",
                description='Can be "ol" for overhead line or "cs" for cable',
                supports_series=False,
                requires_series=False,
                is_output_field=False,
            ),
            ParameterType(
                name="cross_section",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="Cross Section",
                description="Wire cross-section [mm2]",
                supports_series=False,
                requires_series=False,
                is_output_field=False,
            ),
            ParameterType(
                name="references",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.STRING,
                display_name="References",
                description="References for electrical parameters",
                supports_series=False,
                requires_series=False,
                is_output_field=False,
            ),
        ),
    ),
    ComponentType(
        name="Link",
        framework_name=FRAMEWORK_NAME,
        list_name="links",
        description="Links are used for controllable directed flows between two or more buses with arbitrary energy carriers (e.g. HVDC links, converters, conversions between carriers).",  # noqa: E501
        expanded_output_pattern="^(?:p)(?:[2-9]|[1-9]\\d+)$",
        parameter_types=(
            ParameterType(
                name="bus0",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.STRING,
                display_name="Bus0",
                description="Name of origin bus to which link is attached.",
                supports_series=False,
                requires_series=False,
                is_output_field=False,
            ),
            ParameterType(
                name="bus1",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.STRING,
                display_name="Bus1",
                description=(
                    "Name of first destination bus to which link is attached. Further "
                    "destination buses (`bus2`, `bus3`, etc.) are automatically "
                    "expanded as needed."
                ),
                supports_series=False,
                requires_series=False,
                is_output_field=False,
            ),
            ParameterType(
                name="type",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.STRING,
                display_name="Type",
                description="Placeholder for link type. Not implemented.",
                supports_series=False,
                requires_series=False,
                is_output_field=False,
            ),
            ParameterType(
                name="carrier",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.STRING,
                display_name="Carrier",
                description=(
                    "Carrier of the link describing its technology (e.g. gas boiler, "
                    "electrolyser, HVDC link)."
                ),
                supports_series=False,
                requires_series=False,
                is_output_field=False,
            ),
            ParameterType(
                name="efficiency",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="Efficiency",
                description=(
                    "Efficiency of energy transfer from `bus0` to `bus1`. Can be "
                    "time-dependent (e.g. to represent temperature-dependent heat "
                    "pump COP).  Further efficiency attributes for further buses "
                    "(e.g. `bus2`, `bus3`, etc.) are automatically expanded as needed "
                    "(e.g. `efficiency2`, `efficiency3`, etc.). [per unit] A static "
                    "scalar, or a per-timestep series with one value per timestep."
                ),
                supports_series=True,
                requires_series=False,
                is_output_field=False,
            ),
            ParameterType(
                name="active",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.BOOL,
                display_name="Active",
                description=("Whether to consider the component in basic functionality or not"),
                supports_series=False,
                requires_series=False,
                is_output_field=False,
            ),
            ParameterType(
                name="build_year",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.INT,
                display_name="Build Year",
                description="Build year [year]",
                supports_series=False,
                requires_series=False,
                is_output_field=False,
            ),
            ParameterType(
                name="lifetime",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="Lifetime",
                description="Lifetime [years]",
                supports_series=False,
                requires_series=False,
                is_output_field=False,
            ),
            ParameterType(
                name="p_nom",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="P Nom",
                description=(
                    "Limit of power which can pass through link (in units of `bus0`). "
                    "Ignored if `p_nom_extendable=True`. [MW]"
                ),
                supports_series=False,
                requires_series=False,
                is_output_field=False,
            ),
            ParameterType(
                name="p_nom_mod",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="P Nom Mod",
                description="Unit size of link module (e.g. fixed blocks of 100 MW). [MW]",
                supports_series=False,
                requires_series=False,
                is_output_field=False,
            ),
            ParameterType(
                name="p_nom_extendable",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.BOOL,
                display_name="P Nom Extendable",
                description="Switch to allow capacity `p_nom` to be extended.",
                supports_series=False,
                requires_series=False,
                is_output_field=False,
            ),
            ParameterType(
                name="p_nom_min",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="P Nom Min",
                description="If `p_nom_extendable=True`, set its minimum value. [MW]",
                supports_series=False,
                requires_series=False,
                is_output_field=False,
            ),
            ParameterType(
                name="p_nom_max",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="P Nom Max",
                description="If `p_nom_extendable=True`, set its maximum value. [MW]",
                supports_series=False,
                requires_series=False,
                is_output_field=False,
            ),
            ParameterType(
                name="p_nom_set",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="P Nom Set",
                description="If `p_nom` is extendable in optimization, set its value. [MW]",
                supports_series=False,
                requires_series=False,
                is_output_field=False,
            ),
            ParameterType(
                name="p_set",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="P Set",
                description=(
                    "The dispatch set point for `p0` of the link (for optimisation "
                    "and power flow). [MW] A static scalar, or a per-timestep series "
                    "with one value per timestep."
                ),
                supports_series=True,
                requires_series=False,
                is_output_field=False,
            ),
            ParameterType(
                name="p_init",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="P Init",
                description=(
                    "Active power used as a starting point for limiting the ramp in "
                    "the very first snapshot (for optimisation) [MW]"
                ),
                supports_series=False,
                requires_series=False,
                is_output_field=False,
            ),
            ParameterType(
                name="p_min_pu",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="P Min Pu",
                description=(
                    "Minimal dispatch per unit of `p_nom` for the link. Can also be "
                    "negative. [per unit of p_nom] A static scalar, or a per-timestep "
                    "series with one value per timestep."
                ),
                supports_series=True,
                requires_series=False,
                is_output_field=False,
            ),
            ParameterType(
                name="p_max_pu",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="P Max Pu",
                description=(
                    "Maximal dispatch per unit of `p_nom` for the link. Can also be "
                    "negative. [per unit of p_nom] A static scalar, or a per-timestep "
                    "series with one value per timestep."
                ),
                supports_series=True,
                requires_series=False,
                is_output_field=False,
            ),
            ParameterType(
                name="capital_cost",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="Capital Cost",
                description=(
                    "Fixed period costs of extending `p_nom` by 1 MW (unit of `bus0`, "
                    "e.g. annuitized investment costs). Used directly unless "
                    "`overnight_cost` is specified. Any `length` factor must already "
                    "be included. [currency/MW]"
                ),
                supports_series=False,
                requires_series=False,
                is_output_field=False,
            ),
            ParameterType(
                name="overnight_cost",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="Overnight Cost",
                description=(
                    "Overnight (upfront) investment cost per MW (unit of `bus0`). If "
                    "specified, PyPSA calculates annuity using `discount_rate` and "
                    "`lifetime`. Takes precedence over `capital_cost`. [currency/MW]"
                ),
                supports_series=False,
                requires_series=False,
                is_output_field=False,
            ),
            ParameterType(
                name="discount_rate",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="Discount Rate",
                description=(
                    "Discount rate for annuity calculation when using "
                    "`overnight_cost`. Supports 0% rate (simple depreciation). [per "
                    "unit]"
                ),
                supports_series=False,
                requires_series=False,
                is_output_field=False,
            ),
            ParameterType(
                name="fom_cost",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="Fom Cost",
                description=(
                    "Fixed period operation and maintenance costs per MW (unit of "
                    "`bus0`), added to annuitized investment cost. [currency/MW]"
                ),
                supports_series=False,
                requires_series=False,
                is_output_field=False,
            ),
            ParameterType(
                name="marginal_cost",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="Marginal Cost",
                description=(
                    "Marginal cost of 1 MWh consumption from `bus0` (e.g. including "
                    "variable operation and maintenance costs of an electrolyser but "
                    "excluding electricity costs). [currency/MWh] A static scalar, or "
                    "a per-timestep series with one value per timestep."
                ),
                supports_series=True,
                requires_series=False,
                is_output_field=False,
            ),
            ParameterType(
                name="marginal_cost_quadratic",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="Marginal Cost Quadratic",
                description=(
                    "Quadratic marginal cost for 1 MWh of consumption from `bus0`. "
                    "[currency/MWh] A static scalar, or a per-timestep series with "
                    "one value per timestep."
                ),
                supports_series=True,
                requires_series=False,
                is_output_field=False,
            ),
            ParameterType(
                name="stand_by_cost",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="Stand By Cost",
                description=(
                    "Stand-by cost for operating the link. This cost is incurred "
                    "whenever the status is 1 (including when dispatch decision is "
                    "zero). [currency/h] A static scalar, or a per-timestep series "
                    "with one value per timestep."
                ),
                supports_series=True,
                requires_series=False,
                is_output_field=False,
            ),
            ParameterType(
                name="length",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="Length",
                description=(
                    "Length of the link. Useful for calculating `capital_cost` for "
                    "HVDC connections. [km]"
                ),
                supports_series=False,
                requires_series=False,
                is_output_field=False,
            ),
            ParameterType(
                name="terrain_factor",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="Terrain Factor",
                description=(
                    "Terrain factor for increasing `capital_cost` calculated from "
                    "`length`. [per unit]"
                ),
                supports_series=False,
                requires_series=False,
                is_output_field=False,
            ),
            ParameterType(
                name="committable",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.BOOL,
                display_name="Committable",
                description="Apply unit commitment constraints.",
                supports_series=False,
                requires_series=False,
                is_output_field=False,
            ),
            ParameterType(
                name="start_up_cost",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="Start Up Cost",
                description=(
                    "Cost to start up the link. Only used if `committable=True`. [currency]"
                ),
                supports_series=False,
                requires_series=False,
                is_output_field=False,
            ),
            ParameterType(
                name="shut_down_cost",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="Shut Down Cost",
                description=(
                    "Cost to shut down the link. Only used if `committable=True`. [currency]"
                ),
                supports_series=False,
                requires_series=False,
                is_output_field=False,
            ),
            ParameterType(
                name="min_up_time",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.INT,
                display_name="Min Up Time",
                description=(
                    "Minimum number of snapshots for status to be 1.  Only used if "
                    "`committable=True`. Does not consider snapshot weightings. "
                    "[snapshots]"
                ),
                supports_series=False,
                requires_series=False,
                is_output_field=False,
            ),
            ParameterType(
                name="min_down_time",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.INT,
                display_name="Min Down Time",
                description=(
                    "Minimum number of snapshots for status to be 0.  Only used if "
                    "`committable=True`. Does not consider snapshot weightings. "
                    "[snapshots]"
                ),
                supports_series=False,
                requires_series=False,
                is_output_field=False,
            ),
            ParameterType(
                name="up_time_before",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.INT,
                display_name="Up Time Before",
                description=(
                    "Number of snapshots that the link was online before "
                    "network.snapshots start. Only read if `committable=True` and "
                    "`min_up_time>0`. Does not consider snapshot weightings. "
                    "[snapshots]"
                ),
                supports_series=False,
                requires_series=False,
                is_output_field=False,
            ),
            ParameterType(
                name="down_time_before",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.INT,
                display_name="Down Time Before",
                description=(
                    "Number of snapshots that the link was offline before "
                    "network.snapshots start. Only read if `committable=True` and "
                    "`min_down_time>0`. Does not consider snapshot weightings. "
                    "[snapshots]"
                ),
                supports_series=False,
                requires_series=False,
                is_output_field=False,
            ),
            ParameterType(
                name="ramp_limit_up",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="Ramp Limit Up",
                description=(
                    "Maximum increase from one snapshot to the next, per unit of "
                    "`p_nom`. Ignored if NaN. Does not consider snapshot weightings. "
                    "[per unit] A static scalar, or a per-timestep series with one "
                    "value per timestep."
                ),
                supports_series=True,
                requires_series=False,
                is_output_field=False,
            ),
            ParameterType(
                name="ramp_limit_down",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="Ramp Limit Down",
                description=(
                    "Maximum decrease from one snapshot to the next, per unit of "
                    "`p_nom`. Ignored if NaN. Does not consider snapshot weightings. "
                    "[per unit] A static scalar, or a per-timestep series with one "
                    "value per timestep."
                ),
                supports_series=True,
                requires_series=False,
                is_output_field=False,
            ),
            ParameterType(
                name="ramp_limit_start_up",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="Ramp Limit Start Up",
                description=(
                    "Maximum increase at start up, per unit of `p_nom`. Only used if "
                    "`committable=True`. Ignored if NaN. [per unit]"
                ),
                supports_series=False,
                requires_series=False,
                is_output_field=False,
            ),
            ParameterType(
                name="ramp_limit_shut_down",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="Ramp Limit Shut Down",
                description=(
                    "Maximum decrease at shut down, per unit of `p_nom`. Only used if "
                    "`committable=True`. Ignored if NaN. [per unit]"
                ),
                supports_series=False,
                requires_series=False,
                is_output_field=False,
            ),
            ParameterType(
                name="delay",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.INT,
                display_name="Delay",
                description=(
                    "Delay of energy delivery to `bus1` in units of "
                    "`n.snapshot_weightings.generators`. Energy withdrawn from `bus0` "
                    "at snapshot `t` arrives at the first snapshot whose cumulative "
                    "generator weighting start is at least `delay` units later. "
                    "Auto-expanded as `delay2`, `delay3`, etc. for additional ports. "
                    "[snapshot weighting units]"
                ),
                supports_series=False,
                requires_series=False,
                is_output_field=False,
            ),
            ParameterType(
                name="cyclic_delay",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.BOOL,
                display_name="Cyclic Delay",
                description=(
                    "Whether delayed energy wraps cyclically from end to start of the "
                    "optimization period. If False, energy is lost at the tail and "
                    "first snapshots receive nothing from delayed links. "
                    "Auto-expanded as `cyclic_delay2`, `cyclic_delay3`, etc. for "
                    "additional ports."
                ),
                supports_series=False,
                requires_series=False,
                is_output_field=False,
            ),
            ParameterType(
                name="p",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="P",
                description=("Internal power (positive if link is withdrawing from `bus0`). [MW]"),
                supports_series=True,
                requires_series=True,
                is_output_field=True,
            ),
            ParameterType(
                name="p0",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="P0",
                description=("Power at `bus0` (positive if link is withdrawing from `bus0`). [MW]"),
                supports_series=True,
                requires_series=True,
                is_output_field=True,
            ),
            ParameterType(
                name="p1",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="P1",
                description=("Power at `bus1` (positive if link is withdrawing from `bus1`). [MW]"),
                supports_series=True,
                requires_series=True,
                is_output_field=True,
            ),
            ParameterType(
                name="p_nom_opt",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="P Nom Opt",
                description="Optimised nominal capacity. [MW]",
                supports_series=False,
                requires_series=False,
                is_output_field=True,
            ),
            ParameterType(
                name="status",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="Status",
                description=(
                    "Status in the snapshot (1 is on, 0 is off). Only returned if "
                    "`committable=True`."
                ),
                supports_series=True,
                requires_series=True,
                is_output_field=True,
            ),
            ParameterType(
                name="start_up",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="Start Up",
                description=(
                    "Whether the unit was started in the snapshot (1 is yes, 0 is "
                    "no). Only returned if `committable=True`."
                ),
                supports_series=True,
                requires_series=True,
                is_output_field=True,
            ),
            ParameterType(
                name="shut_down",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="Shut Down",
                description=(
                    "Whether the unit was shut down in the snapshot (1 is yes, 0 is "
                    "no).  Only returned if `committable=True`."
                ),
                supports_series=True,
                requires_series=True,
                is_output_field=True,
            ),
            ParameterType(
                name="mu_lower",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="Mu Lower",
                description=(
                    "Shadow price of lower `p_nom` limit  $-F \\\\leq f$. Always "
                    "non-negative. [currency/MW]"
                ),
                supports_series=True,
                requires_series=True,
                is_output_field=True,
            ),
            ParameterType(
                name="mu_upper",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="Mu Upper",
                description=(
                    "Shadow price of upper `p_nom` limit $f \\\\leq F$. Always "
                    "non-negative. [currency/MW]"
                ),
                supports_series=True,
                requires_series=True,
                is_output_field=True,
            ),
            ParameterType(
                name="mu_p_set",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="Mu P Set",
                description="Shadow price of fixed dispatch `p_set` [currency/MWh]",
                supports_series=True,
                requires_series=True,
                is_output_field=True,
            ),
            ParameterType(
                name="mu_ramp_limit_up",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="Mu Ramp Limit Up",
                description="Shadow price of upper ramp up limit [currency/MWh]",
                supports_series=True,
                requires_series=True,
                is_output_field=True,
            ),
            ParameterType(
                name="mu_ramp_limit_down",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="Mu Ramp Limit Down",
                description="Shadow price of lower ramp down limit [currency/MWh]",
                supports_series=True,
                requires_series=True,
                is_output_field=True,
            ),
        ),
    ),
    ComponentType(
        name="Load",
        framework_name=FRAMEWORK_NAME,
        list_name="loads",
        description="Loads represent a demand at the bus they are connected to (e.g. PQ power consumer).",  # noqa: E501
        parameter_types=(
            ParameterType(
                name="bus",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.STRING,
                display_name="Bus",
                description="Name of bus to which load is attached.",
                supports_series=False,
                requires_series=False,
                is_output_field=False,
            ),
            ParameterType(
                name="carrier",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.STRING,
                display_name="Carrier",
                description="Carrier of the load.",
                supports_series=False,
                requires_series=False,
                is_output_field=False,
            ),
            ParameterType(
                name="type",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.STRING,
                display_name="Type",
                description="Placeholder for load type. Not implemented.",
                supports_series=False,
                requires_series=False,
                is_output_field=False,
            ),
            ParameterType(
                name="p_set",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="P Set",
                description=(
                    "Active power consumption (positive if the load is consuming "
                    "power). [MW] A static scalar, or a per-timestep series with one "
                    "value per timestep."
                ),
                supports_series=True,
                requires_series=False,
                is_output_field=False,
            ),
            ParameterType(
                name="q_set",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="Q Set",
                description=(
                    "Reactive power consumption (positive if the load is inductive). "
                    "[MVar] A static scalar, or a per-timestep series with one value "
                    "per timestep."
                ),
                supports_series=True,
                requires_series=False,
                is_output_field=False,
            ),
            ParameterType(
                name="sign",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="Sign",
                description="Sign (opposite sign to generator)",
                supports_series=False,
                requires_series=False,
                is_output_field=False,
            ),
            ParameterType(
                name="p",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="P",
                description="Active power at bus (positive if net load) [MW]",
                supports_series=True,
                requires_series=True,
                is_output_field=True,
            ),
            ParameterType(
                name="q",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="Q",
                description="Reactive power (positive if net load) [MVar]",
                supports_series=True,
                requires_series=True,
                is_output_field=True,
            ),
            ParameterType(
                name="active",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.BOOL,
                display_name="Active",
                description="Whether to consider the component in optimisation or not.",
                supports_series=False,
                requires_series=False,
                is_output_field=False,
            ),
        ),
    ),
    ComponentType(
        name="Process",
        framework_name=FRAMEWORK_NAME,
        list_name="processes",
        description="Processes are used for controllable conversion processes involving two or more buses with arbitrary energy carriers (e.g. conversions between carriers).",  # noqa: E501
        expanded_output_pattern="^(?:p)(?:[2-9]|[1-9]\\d+)$",
        parameter_types=(
            ParameterType(
                name="bus0",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.STRING,
                display_name="Bus0",
                description="Name of first bus to which process is attached.",
                supports_series=False,
                requires_series=False,
                is_output_field=False,
            ),
            ParameterType(
                name="bus1",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.STRING,
                display_name="Bus1",
                description=(
                    "Name of second bus to which process is attached. Further buses "
                    "(`bus2`, `bus3`, etc.) are automatically expanded as needed."
                ),
                supports_series=False,
                requires_series=False,
                is_output_field=False,
            ),
            ParameterType(
                name="type",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.STRING,
                display_name="Type",
                description="Placeholder for process type. Not implemented.",
                supports_series=False,
                requires_series=False,
                is_output_field=False,
            ),
            ParameterType(
                name="carrier",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.STRING,
                display_name="Carrier",
                description=(
                    "Carrier of the process describing its technology (e.g. gas "
                    "boiler, electrolyser, HVDC process)."
                ),
                supports_series=False,
                requires_series=False,
                is_output_field=False,
            ),
            ParameterType(
                name="rate0",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="Rate0",
                description=(
                    "Rate of energy transfer at `bus0` relative to internal power "
                    "`p`. Can be time-dependent (e.g. to represent "
                    "temperature-dependent heat pump COP).  `Rate`s for further buses "
                    "(e.g. `bus2`, `bus3`, etc.) are automatically expanded as needed "
                    "(e.g. `rate2`, `rate3`, etc.). [per unit] A static scalar, or a "
                    "per-timestep series with one value per timestep."
                ),
                supports_series=True,
                requires_series=False,
                is_output_field=False,
            ),
            ParameterType(
                name="rate1",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="Rate1",
                description=(
                    "Rate of energy transfer at `bus1` relative to internal power "
                    "`p`. Can be time-dependent (e.g. to represent "
                    "temperature-dependent heat pump COP).  `Rate`s for further buses "
                    "(e.g. `bus2`, `bus3`, etc.) are automatically expanded as needed "
                    "(e.g. `rate2`, `rate3`, etc.). [per unit] A static scalar, or a "
                    "per-timestep series with one value per timestep."
                ),
                supports_series=True,
                requires_series=False,
                is_output_field=False,
            ),
            ParameterType(
                name="active",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.BOOL,
                display_name="Active",
                description=("Whether to consider the component in basic functionality or not"),
                supports_series=False,
                requires_series=False,
                is_output_field=False,
            ),
            ParameterType(
                name="build_year",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.INT,
                display_name="Build Year",
                description="Build year [year]",
                supports_series=False,
                requires_series=False,
                is_output_field=False,
            ),
            ParameterType(
                name="lifetime",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="Lifetime",
                description="Lifetime [years]",
                supports_series=False,
                requires_series=False,
                is_output_field=False,
            ),
            ParameterType(
                name="p_nom",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="P Nom",
                description=(
                    "Limit of internal power `p` which can pass through process (in "
                    "units of `p`, which equals the flow at any bus whose `rate` is "
                    "set to \u00b11; with the default `rate0=-1` this is the flow at "
                    "`bus0`). Ignored if `p_nom_extendable=True`. [MW]"
                ),
                supports_series=False,
                requires_series=False,
                is_output_field=False,
            ),
            ParameterType(
                name="p_nom_mod",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="P Nom Mod",
                description=("Unit size of process module (e.g. fixed blocks of 100 MW). [MW]"),
                supports_series=False,
                requires_series=False,
                is_output_field=False,
            ),
            ParameterType(
                name="p_nom_extendable",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.BOOL,
                display_name="P Nom Extendable",
                description="Switch to allow capacity `p_nom` to be extended.",
                supports_series=False,
                requires_series=False,
                is_output_field=False,
            ),
            ParameterType(
                name="p_nom_min",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="P Nom Min",
                description="If `p_nom_extendable=True`, set its minimum value. [MW]",
                supports_series=False,
                requires_series=False,
                is_output_field=False,
            ),
            ParameterType(
                name="p_nom_max",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="P Nom Max",
                description="If `p_nom_extendable=True`, set its maximum value. [MW]",
                supports_series=False,
                requires_series=False,
                is_output_field=False,
            ),
            ParameterType(
                name="p_nom_set",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="P Nom Set",
                description="If `p_nom` is extendable in optimization, set its value. [MW]",
                supports_series=False,
                requires_series=False,
                is_output_field=False,
            ),
            ParameterType(
                name="p_set",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="P Set",
                description=(
                    "The dispatch set point for `p0` of the process (for optimisation "
                    "and power flow). [MW] A static scalar, or a per-timestep series "
                    "with one value per timestep."
                ),
                supports_series=True,
                requires_series=False,
                is_output_field=False,
            ),
            ParameterType(
                name="p_init",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="P Init",
                description=(
                    "Active power used as a starting point for limiting the ramp in "
                    "the very first snapshot (for optimisation) [MW]"
                ),
                supports_series=False,
                requires_series=False,
                is_output_field=False,
            ),
            ParameterType(
                name="p_min_pu",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="P Min Pu",
                description=(
                    "Minimal dispatch per unit of `p_nom` for the process. Can also "
                    "be negative. [per unit of p_nom] A static scalar, or a "
                    "per-timestep series with one value per timestep."
                ),
                supports_series=True,
                requires_series=False,
                is_output_field=False,
            ),
            ParameterType(
                name="p_max_pu",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="P Max Pu",
                description=(
                    "Maximal dispatch per unit of `p_nom` for the process. Can also "
                    "be negative. [per unit of p_nom] A static scalar, or a "
                    "per-timestep series with one value per timestep."
                ),
                supports_series=True,
                requires_series=False,
                is_output_field=False,
            ),
            ParameterType(
                name="capital_cost",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="Capital Cost",
                description=(
                    "Fixed period costs of extending `p_nom` by 1 MW (unit of "
                    "internal power `p`, e.g. annuitized investment costs). Used "
                    "directly unless `overnight_cost` is specified. Any `length` "
                    "factor must already be included. [currency/MW]"
                ),
                supports_series=False,
                requires_series=False,
                is_output_field=False,
            ),
            ParameterType(
                name="overnight_cost",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="Overnight Cost",
                description=(
                    "Overnight (upfront) investment cost per MW (unit of internal "
                    "power `p`). If specified, PyPSA calculates annuity using "
                    "`discount_rate` and `lifetime`. Takes precedence over "
                    "`capital_cost`. [currency/MW]"
                ),
                supports_series=False,
                requires_series=False,
                is_output_field=False,
            ),
            ParameterType(
                name="discount_rate",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="Discount Rate",
                description=(
                    "Discount rate for annuity calculation when using "
                    "`overnight_cost`. Supports 0% rate (simple depreciation). [per "
                    "unit]"
                ),
                supports_series=False,
                requires_series=False,
                is_output_field=False,
            ),
            ParameterType(
                name="fom_cost",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="Fom Cost",
                description=(
                    "Fixed period operation and maintenance costs per MW (unit of "
                    "internal power `p`), added to annuitized investment cost. "
                    "[currency/MW]"
                ),
                supports_series=False,
                requires_series=False,
                is_output_field=False,
            ),
            ParameterType(
                name="marginal_cost",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="Marginal Cost",
                description=(
                    "Marginal cost of 1 MWh of internal power `p` (e.g. including "
                    "variable operation and maintenance costs of an electrolyser but "
                    "excluding electricity costs). Equals the cost per MWh at `bus0` "
                    "when `rate0=-1`. [currency/MWh] A static scalar, or a "
                    "per-timestep series with one value per timestep."
                ),
                supports_series=True,
                requires_series=False,
                is_output_field=False,
            ),
            ParameterType(
                name="marginal_cost_quadratic",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="Marginal Cost Quadratic",
                description=(
                    "Quadratic marginal cost for 1 MWh of internal power `p`. "
                    "[currency/MWh] A static scalar, or a per-timestep series with "
                    "one value per timestep."
                ),
                supports_series=True,
                requires_series=False,
                is_output_field=False,
            ),
            ParameterType(
                name="stand_by_cost",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="Stand By Cost",
                description=(
                    "Stand-by cost for operating the process. This cost is incurred "
                    "whenever the status is 1 (including when dispatch decision is "
                    "zero). [currency/h] A static scalar, or a per-timestep series "
                    "with one value per timestep."
                ),
                supports_series=True,
                requires_series=False,
                is_output_field=False,
            ),
            ParameterType(
                name="length",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="Length",
                description=(
                    "Length of the process. Useful for calculating `capital_cost` for "
                    "HVDC connections. [km]"
                ),
                supports_series=False,
                requires_series=False,
                is_output_field=False,
            ),
            ParameterType(
                name="terrain_factor",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="Terrain Factor",
                description=(
                    "Terrain factor for increasing `capital_cost` calculated from "
                    "`length`. [per unit]"
                ),
                supports_series=False,
                requires_series=False,
                is_output_field=False,
            ),
            ParameterType(
                name="committable",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.BOOL,
                display_name="Committable",
                description="Apply unit commitment constraints.",
                supports_series=False,
                requires_series=False,
                is_output_field=False,
            ),
            ParameterType(
                name="start_up_cost",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="Start Up Cost",
                description=(
                    "Cost to start up the process. Only used if `committable=True`. [currency]"
                ),
                supports_series=False,
                requires_series=False,
                is_output_field=False,
            ),
            ParameterType(
                name="shut_down_cost",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="Shut Down Cost",
                description=(
                    "Cost to shut down the process. Only used if `committable=True`. [currency]"
                ),
                supports_series=False,
                requires_series=False,
                is_output_field=False,
            ),
            ParameterType(
                name="min_up_time",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.INT,
                display_name="Min Up Time",
                description=(
                    "Minimum number of snapshots for status to be 1.  Only used if "
                    "`committable=True`. Does not consider snapshot weightings. "
                    "[snapshots]"
                ),
                supports_series=False,
                requires_series=False,
                is_output_field=False,
            ),
            ParameterType(
                name="min_down_time",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.INT,
                display_name="Min Down Time",
                description=(
                    "Minimum number of snapshots for status to be 0.  Only used if "
                    "`committable=True`. Does not consider snapshot weightings. "
                    "[snapshots]"
                ),
                supports_series=False,
                requires_series=False,
                is_output_field=False,
            ),
            ParameterType(
                name="up_time_before",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.INT,
                display_name="Up Time Before",
                description=(
                    "Number of snapshots that the process was online before "
                    "network.snapshots start. Only read if `committable=True` and "
                    "`min_up_time>0`. Does not consider snapshot weightings. "
                    "[snapshots]"
                ),
                supports_series=False,
                requires_series=False,
                is_output_field=False,
            ),
            ParameterType(
                name="down_time_before",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.INT,
                display_name="Down Time Before",
                description=(
                    "Number of snapshots that the process was offline before "
                    "network.snapshots start. Only read if `committable=True` and "
                    "`min_down_time>0`. Does not consider snapshot weightings. "
                    "[snapshots]"
                ),
                supports_series=False,
                requires_series=False,
                is_output_field=False,
            ),
            ParameterType(
                name="ramp_limit_up",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="Ramp Limit Up",
                description=(
                    "Maximum increase from one snapshot to the next, per unit of "
                    "`p_nom`. Ignored if NaN. Does not consider snapshot weightings. "
                    "[per unit] A static scalar, or a per-timestep series with one "
                    "value per timestep."
                ),
                supports_series=True,
                requires_series=False,
                is_output_field=False,
            ),
            ParameterType(
                name="ramp_limit_down",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="Ramp Limit Down",
                description=(
                    "Maximum decrease from one snapshot to the next, per unit of "
                    "`p_nom`. Ignored if NaN. Does not consider snapshot weightings. "
                    "[per unit] A static scalar, or a per-timestep series with one "
                    "value per timestep."
                ),
                supports_series=True,
                requires_series=False,
                is_output_field=False,
            ),
            ParameterType(
                name="ramp_limit_start_up",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="Ramp Limit Start Up",
                description=(
                    "Maximum increase at start up, per unit of `p_nom`. Only used if "
                    "`committable=True`. Ignored if NaN. [per unit]"
                ),
                supports_series=False,
                requires_series=False,
                is_output_field=False,
            ),
            ParameterType(
                name="ramp_limit_shut_down",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="Ramp Limit Shut Down",
                description=(
                    "Maximum decrease at shut down, per unit of `p_nom`. Only used if "
                    "`committable=True`. Ignored if NaN. [per unit]"
                ),
                supports_series=False,
                requires_series=False,
                is_output_field=False,
            ),
            ParameterType(
                name="delay0",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.INT,
                display_name="Delay0",
                description=(
                    "Delay of energy delivery to `bus0` in units of "
                    "`n.snapshot_weightings.generators`. Energy withdrawn at snapshot "
                    "`t` arrives at the first snapshot whose cumulative generator "
                    "weighting start is at least `delay0` units later. Auto-expanded "
                    "as `delay2`, `delay3`, etc. for additional ports. [snapshot "
                    "weighting units]"
                ),
                supports_series=False,
                requires_series=False,
                is_output_field=False,
            ),
            ParameterType(
                name="cyclic_delay0",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.BOOL,
                display_name="Cyclic Delay0",
                description=(
                    "Whether delayed energy wraps cyclically from end to start of the "
                    "optimization period. If False, energy is lost at the tail and "
                    "first snapshots receive nothing from delayed processes. "
                    "Auto-expanded as `cyclic_delay2`, `cyclic_delay3`, etc. for "
                    "additional ports."
                ),
                supports_series=False,
                requires_series=False,
                is_output_field=False,
            ),
            ParameterType(
                name="delay1",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.INT,
                display_name="Delay1",
                description=(
                    "Delay of energy delivery to `bus1` in units of "
                    "`n.snapshot_weightings.generators`. Energy withdrawn at snapshot "
                    "`t` arrives at the first snapshot whose cumulative generator "
                    "weighting start is at least `delay1` units later. Auto-expanded "
                    "as `delay2`, `delay3`, etc. for additional ports. [snapshot "
                    "weighting units]"
                ),
                supports_series=False,
                requires_series=False,
                is_output_field=False,
            ),
            ParameterType(
                name="cyclic_delay1",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.BOOL,
                display_name="Cyclic Delay1",
                description=(
                    "Whether delayed energy wraps cyclically from end to start of the "
                    "optimization period. If False, energy is lost at the tail and "
                    "first snapshots receive nothing from delayed processes. "
                    "Auto-expanded as `cyclic_delay2`, `cyclic_delay3`, etc. for "
                    "additional ports."
                ),
                supports_series=False,
                requires_series=False,
                is_output_field=False,
            ),
            ParameterType(
                name="p",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="P",
                description="Power in component. [MW]",
                supports_series=True,
                requires_series=True,
                is_output_field=True,
            ),
            ParameterType(
                name="p0",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="P0",
                description=(
                    "Power at `bus0` (positive if process is withdrawing from `bus0`). [MW]"
                ),
                supports_series=True,
                requires_series=True,
                is_output_field=True,
            ),
            ParameterType(
                name="p1",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="P1",
                description=(
                    "Power at `bus1` (positive if process is withdrawing from `bus1`). [MW]"
                ),
                supports_series=True,
                requires_series=True,
                is_output_field=True,
            ),
            ParameterType(
                name="p_nom_opt",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="P Nom Opt",
                description="Optimised nominal capacity. [MW]",
                supports_series=False,
                requires_series=False,
                is_output_field=True,
            ),
            ParameterType(
                name="status",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="Status",
                description=(
                    "Status in the snapshot (1 is on, 0 is off). Only returned if "
                    "`committable=True`."
                ),
                supports_series=True,
                requires_series=True,
                is_output_field=True,
            ),
            ParameterType(
                name="start_up",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="Start Up",
                description=(
                    "Whether the unit was started in the snapshot (1 is yes, 0 is "
                    "no). Only returned if `committable=True`."
                ),
                supports_series=True,
                requires_series=True,
                is_output_field=True,
            ),
            ParameterType(
                name="shut_down",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="Shut Down",
                description=(
                    "Whether the unit was shut down in the snapshot (1 is yes, 0 is "
                    "no).  Only returned if `committable=True`."
                ),
                supports_series=True,
                requires_series=True,
                is_output_field=True,
            ),
            ParameterType(
                name="mu_lower",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="Mu Lower",
                description=(
                    "Shadow price of lower `p_nom` limit  $-F \\\\leq f$. Always "
                    "non-negative. [currency/MW]"
                ),
                supports_series=True,
                requires_series=True,
                is_output_field=True,
            ),
            ParameterType(
                name="mu_upper",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="Mu Upper",
                description=(
                    "Shadow price of upper `p_nom` limit $f \\\\leq F$. Always "
                    "non-negative. [currency/MW]"
                ),
                supports_series=True,
                requires_series=True,
                is_output_field=True,
            ),
            ParameterType(
                name="mu_p_set",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="Mu P Set",
                description="Shadow price of fixed dispatch `p_set` [currency/MWh]",
                supports_series=True,
                requires_series=True,
                is_output_field=True,
            ),
            ParameterType(
                name="mu_ramp_limit_up",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="Mu Ramp Limit Up",
                description="Shadow price of upper ramp up limit [currency/MWh]",
                supports_series=True,
                requires_series=True,
                is_output_field=True,
            ),
            ParameterType(
                name="mu_ramp_limit_down",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="Mu Ramp Limit Down",
                description="Shadow price of lower ramp down limit [currency/MWh]",
                supports_series=True,
                requires_series=True,
                is_output_field=True,
            ),
        ),
    ),
    ComponentType(
        name="Shape",
        framework_name=FRAMEWORK_NAME,
        list_name="shapes",
        description="Geographical shapes of network components.",  # noqa: E501
        parameter_types=(
            ParameterType(
                name="geometry",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.STRING,
                display_name="Geometry",
                description="Geometry WKT geometry string.",
                supports_series=False,
                requires_series=False,
                is_output_field=False,
            ),
            ParameterType(
                name="component",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.STRING,
                display_name="Component",
                description="Component type",
                supports_series=False,
                requires_series=False,
                is_output_field=False,
            ),
            ParameterType(
                name="idx",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.STRING,
                display_name="Idx",
                description="Name of the component in index.",
                supports_series=False,
                requires_series=False,
                is_output_field=False,
            ),
            ParameterType(
                name="type",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.STRING,
                display_name="Type",
                description="Type of geometry",
                supports_series=False,
                requires_series=False,
                is_output_field=False,
            ),
        ),
    ),
    ComponentType(
        name="ShuntImpedance",
        framework_name=FRAMEWORK_NAME,
        list_name="shunt_impedances",
        description="Shunt with voltage-dependent admittance.",  # noqa: E501
        parameter_types=(
            ParameterType(
                name="bus",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.STRING,
                display_name="Bus",
                description="Name of bus to which shunt impedance is attached.",
                supports_series=False,
                requires_series=False,
                is_output_field=False,
            ),
            ParameterType(
                name="g",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="G",
                description="Shunt conductivity. [Siemens]",
                supports_series=False,
                requires_series=False,
                is_output_field=False,
            ),
            ParameterType(
                name="b",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="B",
                description="Shunt susceptance. [Siemens]",
                supports_series=False,
                requires_series=False,
                is_output_field=False,
            ),
            ParameterType(
                name="sign",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="Sign",
                description=("Power sign (sign convention so that `g>0` withdraws `p` from bus)"),
                supports_series=False,
                requires_series=False,
                is_output_field=False,
            ),
            ParameterType(
                name="p",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="P",
                description="Active power at bus (positive if net load) [MW]",
                supports_series=True,
                requires_series=True,
                is_output_field=True,
            ),
            ParameterType(
                name="q",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="Q",
                description="Reactive power (positive if net generation) [MVar]",
                supports_series=True,
                requires_series=True,
                is_output_field=True,
            ),
            ParameterType(
                name="g_pu",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="G Pu",
                description="Calculated from `g` and `n.buses.v_nom` [per unit]",
                supports_series=False,
                requires_series=False,
                is_output_field=True,
            ),
            ParameterType(
                name="b_pu",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="B Pu",
                description="Calculated from `b` and `n.buses.v_nom` [per unit]",
                supports_series=False,
                requires_series=False,
                is_output_field=True,
            ),
            ParameterType(
                name="active",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.BOOL,
                display_name="Active",
                description="Whether to consider the component as active component or not",
                supports_series=False,
                requires_series=False,
                is_output_field=False,
            ),
        ),
    ),
    ComponentType(
        name="StorageUnit",
        framework_name=FRAMEWORK_NAME,
        list_name="storage_units",
        description="Storage units enable inter-temporal energy shifting with fixed nominal-energy-to-nominal-power ratio.",  # noqa: E501
        parameter_types=(
            ParameterType(
                name="bus",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.STRING,
                display_name="Bus",
                description="Name of bus to which storage unit is attached.",
                supports_series=False,
                requires_series=False,
                is_output_field=False,
            ),
            ParameterType(
                name="control",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.STRING,
                display_name="Control",
                description=('P,Q,V control strategy for PF, must be "PQ", "PV" or "Slack".'),
                supports_series=False,
                requires_series=False,
                is_output_field=False,
            ),
            ParameterType(
                name="type",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.STRING,
                display_name="Type",
                description="Placeholder for storage unit type. Not yet implemented.",
                supports_series=False,
                requires_series=False,
                is_output_field=False,
            ),
            ParameterType(
                name="p_nom",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="P Nom",
                description=(
                    "Nominal power for limits on `p` in optimisation. Ignored if "
                    "`p_nom_extendable=True`. [MW]"
                ),
                supports_series=False,
                requires_series=False,
                is_output_field=False,
            ),
            ParameterType(
                name="p_nom_mod",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="P Nom Mod",
                description=(
                    "Nominal power of the storage unit module. Introduces integer "
                    "variables if set. [MW]"
                ),
                supports_series=False,
                requires_series=False,
                is_output_field=False,
            ),
            ParameterType(
                name="p_nom_extendable",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.BOOL,
                display_name="P Nom Extendable",
                description=("Switch to allow capacity `p_nom` to be extended in optimisation."),
                supports_series=False,
                requires_series=False,
                is_output_field=False,
            ),
            ParameterType(
                name="p_nom_min",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="P Nom Min",
                description=(
                    "If `p_nom_extendable=True`, set the minimum value of `p_nom_opt`. [MW]"
                ),
                supports_series=False,
                requires_series=False,
                is_output_field=False,
            ),
            ParameterType(
                name="p_nom_max",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="P Nom Max",
                description=(
                    "If `p_nom_extendable=True`, set the maximum value of `p_nom_opt`. [MW]"
                ),
                supports_series=False,
                requires_series=False,
                is_output_field=False,
            ),
            ParameterType(
                name="p_nom_set",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="P Nom Set",
                description=("If `p_nom_extendable=True`, set the value of `p_nom_opt`. [MW]"),
                supports_series=False,
                requires_series=False,
                is_output_field=False,
            ),
            ParameterType(
                name="p_min_pu",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="P Min Pu",
                description=(
                    "The minimum output for each snapshot per unit of `p_nom` for the "
                    "optimisation. Negative sign implies storing mode withdrawing "
                    "power from bus. [per unit] A static scalar, or a per-timestep "
                    "series with one value per timestep."
                ),
                supports_series=True,
                requires_series=False,
                is_output_field=False,
            ),
            ParameterType(
                name="p_max_pu",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="P Max Pu",
                description=(
                    "The maximum output for each snapshot per unit of `p_nom` for the "
                    "optimisation. Positive sign implies discharging mode injecting "
                    "power into bus. [per unit] A static scalar, or a per-timestep "
                    "series with one value per timestep."
                ),
                supports_series=True,
                requires_series=False,
                is_output_field=False,
            ),
            ParameterType(
                name="p_set",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="P Set",
                description=(
                    "Active power set point. Sets p directly in power flow. In LOPF "
                    "optimisation constrains net power (p_dispatch - p_store) [MW] A "
                    "static scalar, or a per-timestep series with one value per "
                    "timestep."
                ),
                supports_series=True,
                requires_series=False,
                is_output_field=False,
            ),
            ParameterType(
                name="q_set",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="Q Set",
                description=(
                    "Reactive power set point (for power flow only) [MVar] A static "
                    "scalar, or a per-timestep series with one value per timestep."
                ),
                supports_series=True,
                requires_series=False,
                is_output_field=False,
            ),
            ParameterType(
                name="p_dispatch_set",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="P Dispatch Set",
                description=(
                    "Active power dispatch set point (for optimisation only) [MW] A "
                    "static scalar, or a per-timestep series with one value per "
                    "timestep."
                ),
                supports_series=True,
                requires_series=False,
                is_output_field=False,
            ),
            ParameterType(
                name="p_store_set",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="P Store Set",
                description=(
                    "Active power charging set point (for optimisation only) [MW] A "
                    "static scalar, or a per-timestep series with one value per "
                    "timestep."
                ),
                supports_series=True,
                requires_series=False,
                is_output_field=False,
            ),
            ParameterType(
                name="sign",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="Sign",
                description="Sign denoting the orientation of the dispatch variable.",
                supports_series=False,
                requires_series=False,
                is_output_field=False,
            ),
            ParameterType(
                name="carrier",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.STRING,
                display_name="Carrier",
                description=(
                    "Prime mover energy carrier (e.g. coal, gas, wind, solar); "
                    "required for global constraints on primary energy in "
                    "optimisation"
                ),
                supports_series=False,
                requires_series=False,
                is_output_field=False,
            ),
            ParameterType(
                name="spill_cost",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="Spill Cost",
                description=(
                    "Cost of spilling 1 MWh [currency/MWh] A static scalar, or a "
                    "per-timestep series with one value per timestep."
                ),
                supports_series=True,
                requires_series=False,
                is_output_field=False,
            ),
            ParameterType(
                name="marginal_cost",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="Marginal Cost",
                description=(
                    "Marginal cost of production (discharge) of 1 MWh. [currency/MWh] "
                    "A static scalar, or a per-timestep series with one value per "
                    "timestep."
                ),
                supports_series=True,
                requires_series=False,
                is_output_field=False,
            ),
            ParameterType(
                name="marginal_cost_quadratic",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="Marginal Cost Quadratic",
                description=(
                    "Quadratic marginal cost of production (discharge) of 1 MWh. "
                    "[currency/MWh] A static scalar, or a per-timestep series with "
                    "one value per timestep."
                ),
                supports_series=True,
                requires_series=False,
                is_output_field=False,
            ),
            ParameterType(
                name="marginal_cost_storage",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="Marginal Cost Storage",
                description=(
                    "Marginal cost of energy storage of 1 MWh for one hour. "
                    "[currency/MWh/h] A static scalar, or a per-timestep series with "
                    "one value per timestep."
                ),
                supports_series=True,
                requires_series=False,
                is_output_field=False,
            ),
            ParameterType(
                name="capital_cost",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="Capital Cost",
                description=(
                    "Fixed period costs of extending `p_nom` by 1 MW (e.g. annuitized "
                    "investment costs). Used directly unless `overnight_cost` is "
                    "specified. [currency/MW]"
                ),
                supports_series=False,
                requires_series=False,
                is_output_field=False,
            ),
            ParameterType(
                name="overnight_cost",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="Overnight Cost",
                description=(
                    "Overnight (upfront) investment cost per MW. If specified, PyPSA "
                    "calculates annuity using `discount_rate` and `lifetime`. Takes "
                    "precedence over `capital_cost`. [currency/MW]"
                ),
                supports_series=False,
                requires_series=False,
                is_output_field=False,
            ),
            ParameterType(
                name="discount_rate",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="Discount Rate",
                description=(
                    "Discount rate for annuity calculation when using "
                    "`overnight_cost`. Supports 0% rate (simple depreciation). [per "
                    "unit]"
                ),
                supports_series=False,
                requires_series=False,
                is_output_field=False,
            ),
            ParameterType(
                name="fom_cost",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="Fom Cost",
                description=(
                    "Fixed period operation and maintenance costs per MW, added to "
                    "annuitized investment cost. [currency/MW]"
                ),
                supports_series=False,
                requires_series=False,
                is_output_field=False,
            ),
            ParameterType(
                name="active",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.BOOL,
                display_name="Active",
                description="Whether to consider the component in optimisation or not",
                supports_series=False,
                requires_series=False,
                is_output_field=False,
            ),
            ParameterType(
                name="build_year",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.INT,
                display_name="Build Year",
                description="Build year [year]",
                supports_series=False,
                requires_series=False,
                is_output_field=False,
            ),
            ParameterType(
                name="lifetime",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="Lifetime",
                description="Lifetime [years]",
                supports_series=False,
                requires_series=False,
                is_output_field=False,
            ),
            ParameterType(
                name="state_of_charge_initial",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="State Of Charge Initial",
                description=("State of charge before the snapshots in the optimisation. [MWh]"),
                supports_series=False,
                requires_series=False,
                is_output_field=False,
            ),
            ParameterType(
                name="state_of_charge_initial_per_period",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.BOOL,
                display_name="State Of Charge Initial Per Period",
                description=(
                    "Switch: if True, the state of charge at the beginning of an "
                    "investment period is set to `state_of_charge_initial`."
                ),
                supports_series=False,
                requires_series=False,
                is_output_field=False,
            ),
            ParameterType(
                name="state_of_charge_set",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="State Of Charge Set",
                description=(
                    "State of charge set points for snapshots in the optimisation. "
                    "[MWh] A static scalar, or a per-timestep series with one value "
                    "per timestep."
                ),
                supports_series=True,
                requires_series=False,
                is_output_field=False,
            ),
            ParameterType(
                name="cyclic_state_of_charge",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.BOOL,
                display_name="Cyclic State Of Charge",
                description=(
                    "Switch: if True, then `state_of_charge_initial` is ignored and "
                    "the initial state of charge is set to the final state of charge "
                    "for the group of snapshots in the optimisation (`soc[-1] = "
                    "soc[len(snapshots)-1]`)."
                ),
                supports_series=False,
                requires_series=False,
                is_output_field=False,
            ),
            ParameterType(
                name="cyclic_state_of_charge_per_period",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.BOOL,
                display_name="Cyclic State Of Charge Per Period",
                description=(
                    "Switch: if True, the cyclic constraints are applied to each "
                    "investment period separately."
                ),
                supports_series=False,
                requires_series=False,
                is_output_field=False,
            ),
            ParameterType(
                name="max_hours",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="Max Hours",
                description=(
                    "Maximum state of charge capacity in terms of hours at full "
                    "output power capacity `p_nom` [hours]"
                ),
                supports_series=False,
                requires_series=False,
                is_output_field=False,
            ),
            ParameterType(
                name="efficiency_store",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="Efficiency Store",
                description=(
                    "Efficiency of storage on the way into the storage. [per unit] A "
                    "static scalar, or a per-timestep series with one value per "
                    "timestep."
                ),
                supports_series=True,
                requires_series=False,
                is_output_field=False,
            ),
            ParameterType(
                name="efficiency_dispatch",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="Efficiency Dispatch",
                description=(
                    "Efficiency of storage on the way out of the storage. [per unit] "
                    "A static scalar, or a per-timestep series with one value per "
                    "timestep."
                ),
                supports_series=True,
                requires_series=False,
                is_output_field=False,
            ),
            ParameterType(
                name="standing_loss",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="Standing Loss",
                description=(
                    "Losses per hour to state of charge. [per unit] A static scalar, "
                    "or a per-timestep series with one value per timestep."
                ),
                supports_series=True,
                requires_series=False,
                is_output_field=False,
            ),
            ParameterType(
                name="inflow",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="Inflow",
                description=(
                    "Inflow to the state of charge (e.g. due to river inflow in hydro "
                    "reservoir). [MW] A static scalar, or a per-timestep series with "
                    "one value per timestep."
                ),
                supports_series=True,
                requires_series=False,
                is_output_field=False,
            ),
            ParameterType(
                name="p",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="P",
                description="Active power at bus (positive if net generation) [MW]",
                supports_series=True,
                requires_series=True,
                is_output_field=True,
            ),
            ParameterType(
                name="p_dispatch",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="P Dispatch",
                description="Active power dispatch at bus [MW]",
                supports_series=True,
                requires_series=True,
                is_output_field=True,
            ),
            ParameterType(
                name="p_store",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="P Store",
                description="Active power charging at bus [MW]",
                supports_series=True,
                requires_series=True,
                is_output_field=True,
            ),
            ParameterType(
                name="q",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="Q",
                description="Reactive power (positive if net generation) [MVar]",
                supports_series=True,
                requires_series=True,
                is_output_field=True,
            ),
            ParameterType(
                name="state_of_charge",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="State Of Charge",
                description="State of charge as calculated by the optimisation. [MWh]",
                supports_series=True,
                requires_series=True,
                is_output_field=True,
            ),
            ParameterType(
                name="spill",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="Spill",
                description=(
                    "Spillage for each snapshot (e.g. hydro-dam letting water flow "
                    "over the spillway without generating electricity). [MW]"
                ),
                supports_series=True,
                requires_series=True,
                is_output_field=True,
            ),
            ParameterType(
                name="p_nom_opt",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="P Nom Opt",
                description="Optimised nominal power. [MW]",
                supports_series=False,
                requires_series=False,
                is_output_field=True,
            ),
            ParameterType(
                name="mu_upper",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="Mu Upper",
                description="Shadow price of upper p_nom limit [currency/MWh]",
                supports_series=True,
                requires_series=True,
                is_output_field=True,
            ),
            ParameterType(
                name="mu_lower",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="Mu Lower",
                description="Shadow price of lower p_nom limit [currency/MWh]",
                supports_series=True,
                requires_series=True,
                is_output_field=True,
            ),
            ParameterType(
                name="mu_state_of_charge_set",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="Mu State Of Charge Set",
                description=(
                    "Shadow price of fixed state of charge state_of_charge_set [currency/MWh]"
                ),
                supports_series=True,
                requires_series=True,
                is_output_field=True,
            ),
            ParameterType(
                name="mu_energy_balance",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="Mu Energy Balance",
                description="Shadow price of storage consistency equations [currency/MWh]",
                supports_series=True,
                requires_series=True,
                is_output_field=True,
            ),
        ),
    ),
    ComponentType(
        name="Store",
        framework_name=FRAMEWORK_NAME,
        list_name="stores",
        description="Stores provide fundamental inter-temporal storage functionality not limited in charging or discharging power.",  # noqa: E501
        parameter_types=(
            ParameterType(
                name="bus",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.STRING,
                display_name="Bus",
                description="Name of bus to which store is attached.",
                supports_series=False,
                requires_series=False,
                is_output_field=False,
            ),
            ParameterType(
                name="type",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.STRING,
                display_name="Type",
                description="Placeholder for store type. Not yet implemented.",
                supports_series=False,
                requires_series=False,
                is_output_field=False,
            ),
            ParameterType(
                name="carrier",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.STRING,
                display_name="Carrier",
                description="Carrier of the store.",
                supports_series=False,
                requires_series=False,
                is_output_field=False,
            ),
            ParameterType(
                name="e_nom",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="E Nom",
                description=(
                    "Nominal energy capacity (i.e. limit on `e`). Ignored if "
                    "`e_nom_extendable=True`. [MWh]"
                ),
                supports_series=False,
                requires_series=False,
                is_output_field=False,
            ),
            ParameterType(
                name="e_nom_mod",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="E Nom Mod",
                description=(
                    "Nominal energy capacity of the store module. Introduces integer "
                    "variables if set. [MWh]"
                ),
                supports_series=False,
                requires_series=False,
                is_output_field=False,
            ),
            ParameterType(
                name="e_nom_extendable",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.BOOL,
                display_name="E Nom Extendable",
                description=("Switch to allow capacity `e_nom` to be extended in optimisation."),
                supports_series=False,
                requires_series=False,
                is_output_field=False,
            ),
            ParameterType(
                name="e_nom_min",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="E Nom Min",
                description=(
                    "If `e_nom_extendable=True`, set the minimum value of `e_nom_opt`. [MWh]"
                ),
                supports_series=False,
                requires_series=False,
                is_output_field=False,
            ),
            ParameterType(
                name="e_nom_max",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="E Nom Max",
                description=(
                    "If `e_nom_extendable=True`, set the maximum value of `e_nom_opt`. [MWh]"
                ),
                supports_series=False,
                requires_series=False,
                is_output_field=False,
            ),
            ParameterType(
                name="e_nom_set",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="E Nom Set",
                description=("If `e_nom_extendable=True`, set the value of `e_nom_opt`. [MWh]"),
                supports_series=False,
                requires_series=False,
                is_output_field=False,
            ),
            ParameterType(
                name="e_min_pu",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="E Min Pu",
                description=(
                    "Minimal value of `e` relative to `e_nom` for the optimisation. "
                    "[per unit] A static scalar, or a per-timestep series with one "
                    "value per timestep."
                ),
                supports_series=True,
                requires_series=False,
                is_output_field=False,
            ),
            ParameterType(
                name="e_max_pu",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="E Max Pu",
                description=(
                    "Maximal value of `e` relative to `e_nom` for the optimisation. "
                    "[per unit] A static scalar, or a per-timestep series with one "
                    "value per timestep."
                ),
                supports_series=True,
                requires_series=False,
                is_output_field=False,
            ),
            ParameterType(
                name="e_initial",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="E Initial",
                description="Energy before the snapshots in the optimisation. [MWh]",
                supports_series=False,
                requires_series=False,
                is_output_field=False,
            ),
            ParameterType(
                name="e_initial_per_period",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.BOOL,
                display_name="E Initial Per Period",
                description=(
                    "Switch: if True, then at the beginning of each investment period "
                    "`e` is set to `e_initial`."
                ),
                supports_series=False,
                requires_series=False,
                is_output_field=False,
            ),
            ParameterType(
                name="e_cyclic",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.BOOL,
                display_name="E Cyclic",
                description=(
                    "Switch: if True, then `e_initial` is ignored and the initial "
                    "energy is set to the final energy for the group of snapshots in "
                    "the optimisation."
                ),
                supports_series=False,
                requires_series=False,
                is_output_field=False,
            ),
            ParameterType(
                name="e_cyclic_per_period",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.BOOL,
                display_name="E Cyclic Per Period",
                description=(
                    "Switch: if True, then the cyclic constraints are applied to each "
                    "investment period separately."
                ),
                supports_series=False,
                requires_series=False,
                is_output_field=False,
            ),
            ParameterType(
                name="p_set",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="P Set",
                description=(
                    "Active power set point (for optimisation and power flow) [MW] A "
                    "static scalar, or a per-timestep series with one value per "
                    "timestep."
                ),
                supports_series=True,
                requires_series=False,
                is_output_field=False,
            ),
            ParameterType(
                name="q_set",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="Q Set",
                description=(
                    "Reactive power set point (for power flow only) [MVar] A static "
                    "scalar, or a per-timestep series with one value per timestep."
                ),
                supports_series=True,
                requires_series=False,
                is_output_field=False,
            ),
            ParameterType(
                name="e_set",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="E Set",
                description=(
                    "Fixed energy filling level set point (for optimisation only) "
                    "[MWh] A static scalar, or a per-timestep series with one value "
                    "per timestep."
                ),
                supports_series=True,
                requires_series=False,
                is_output_field=False,
            ),
            ParameterType(
                name="sign",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="Sign",
                description="Sign denoting orientation of the energy variable (`e`).",
                supports_series=False,
                requires_series=False,
                is_output_field=False,
            ),
            ParameterType(
                name="marginal_cost",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="Marginal Cost",
                description=(
                    "Marginal cost applied to both charging and discharging of 1 MWh. "
                    "[currency/MWh] A static scalar, or a per-timestep series with "
                    "one value per timestep."
                ),
                supports_series=True,
                requires_series=False,
                is_output_field=False,
            ),
            ParameterType(
                name="marginal_cost_quadratic",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="Marginal Cost Quadratic",
                description=(
                    "Quadratic marginal cost of applied to charging and discharging "
                    "of 1 MWh. [currency/MWh] A static scalar, or a per-timestep "
                    "series with one value per timestep."
                ),
                supports_series=True,
                requires_series=False,
                is_output_field=False,
            ),
            ParameterType(
                name="marginal_cost_storage",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="Marginal Cost Storage",
                description=(
                    "Marginal cost of energy storage of 1 MWh for one hour. "
                    "[currency/MWh/h] A static scalar, or a per-timestep series with "
                    "one value per timestep."
                ),
                supports_series=True,
                requires_series=False,
                is_output_field=False,
            ),
            ParameterType(
                name="capital_cost",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="Capital Cost",
                description=(
                    "Fixed period costs of extending `e_nom` by 1 MWh (e.g. "
                    "annuitized investment costs). Used directly unless "
                    "`overnight_cost` is specified. [currency/MWh]"
                ),
                supports_series=False,
                requires_series=False,
                is_output_field=False,
            ),
            ParameterType(
                name="overnight_cost",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="Overnight Cost",
                description=(
                    "Overnight (upfront) investment cost per MWh. If specified, PyPSA "
                    "calculates annuity using `discount_rate` and `lifetime`. Takes "
                    "precedence over `capital_cost`. [currency/MWh]"
                ),
                supports_series=False,
                requires_series=False,
                is_output_field=False,
            ),
            ParameterType(
                name="discount_rate",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="Discount Rate",
                description=(
                    "Discount rate for annuity calculation when using "
                    "`overnight_cost`. Supports 0% rate (simple depreciation). [per "
                    "unit]"
                ),
                supports_series=False,
                requires_series=False,
                is_output_field=False,
            ),
            ParameterType(
                name="fom_cost",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="Fom Cost",
                description=(
                    "Fixed period operation and maintenance costs per MWh, added to "
                    "annuitized investment cost. [currency/MWh]"
                ),
                supports_series=False,
                requires_series=False,
                is_output_field=False,
            ),
            ParameterType(
                name="standing_loss",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="Standing Loss",
                description=(
                    "Losses per hour to energy level. [per unit] A static scalar, or "
                    "a per-timestep series with one value per timestep."
                ),
                supports_series=True,
                requires_series=False,
                is_output_field=False,
            ),
            ParameterType(
                name="active",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.BOOL,
                display_name="Active",
                description="Whether to consider the component in optimisation or not",
                supports_series=False,
                requires_series=False,
                is_output_field=False,
            ),
            ParameterType(
                name="build_year",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.INT,
                display_name="Build Year",
                description="Build year [year]",
                supports_series=False,
                requires_series=False,
                is_output_field=False,
            ),
            ParameterType(
                name="lifetime",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="Lifetime",
                description="Lifetime [years]",
                supports_series=False,
                requires_series=False,
                is_output_field=False,
            ),
            ParameterType(
                name="p",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="P",
                description="Power at bus (positive if net supply) [MW]",
                supports_series=True,
                requires_series=True,
                is_output_field=True,
            ),
            ParameterType(
                name="q",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="Q",
                description="Reactive power (positive if net supply) [MVar]",
                supports_series=True,
                requires_series=True,
                is_output_field=True,
            ),
            ParameterType(
                name="e",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="E",
                description=("Energy level of store as calculated by the optimisation. [MWh]"),
                supports_series=True,
                requires_series=True,
                is_output_field=True,
            ),
            ParameterType(
                name="e_nom_opt",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="E Nom Opt",
                description=("Optimised nominal energy capacity outputed by optimisation. [MWh]"),
                supports_series=False,
                requires_series=False,
                is_output_field=True,
            ),
            ParameterType(
                name="mu_upper",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="Mu Upper",
                description="Shadow price of upper `e_nom` limit [currency/MWh]",
                supports_series=True,
                requires_series=True,
                is_output_field=True,
            ),
            ParameterType(
                name="mu_lower",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="Mu Lower",
                description="Shadow price of lower `e_nom` limit [currency/MWh]",
                supports_series=True,
                requires_series=True,
                is_output_field=True,
            ),
            ParameterType(
                name="mu_energy_balance",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="Mu Energy Balance",
                description=(
                    "Shadow price of storage consistency equations (i.e. water "
                    "values) [currency/MWh]"
                ),
                supports_series=True,
                requires_series=True,
                is_output_field=True,
            ),
        ),
    ),
    ComponentType(
        name="Transformer",
        framework_name=FRAMEWORK_NAME,
        list_name="transformers",
        description="2-winding transformer.",  # noqa: E501
        parameter_types=(
            ParameterType(
                name="bus0",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.STRING,
                display_name="Bus0",
                description=(
                    "Name of origin bus (typically higher voltage) to which "
                    "transformer is attached."
                ),
                supports_series=False,
                requires_series=False,
                is_output_field=False,
            ),
            ParameterType(
                name="bus1",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.STRING,
                display_name="Bus1",
                description=(
                    "Name of destination bus (typically lower voltage) to which "
                    "transformer is attached."
                ),
                supports_series=False,
                requires_series=False,
                is_output_field=False,
            ),
            ParameterType(
                name="type",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.STRING,
                display_name="Type",
                description=(
                    "Name of 2-winding transformer standard type. If this is not an "
                    'empty string "", the transformer type impedance parameters are '
                    "taken from the standard type along with `num_parallel`. This "
                    "will override any values set in `r`, `x`, `g`, `b`, `s_nom`, "
                    "`tap_ratio`, `tap_side` and `phase_shift`. If the string is "
                    "empty, values manually provided for `r`, `x`, etc. are taken."
                ),
                supports_series=False,
                requires_series=False,
                is_output_field=False,
            ),
            ParameterType(
                name="model",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.STRING,
                display_name="Model",
                description=(
                    'Model used for admittance matrix; can be "t" or "pi"; defaults '
                    'to "t" following physics and DIgSILENT PowerFactory'
                ),
                supports_series=False,
                requires_series=False,
                is_output_field=False,
            ),
            ParameterType(
                name="x",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="X",
                description=(
                    "Series reactance (per unit, using `s_nom` as base power and "
                    "`v_nom` as base voltage); must be non-zero for AC branch in "
                    "linear power flow. Series impedance $z = r + jx$ must be "
                    "non-zero for the non-linear power flow. Ignored if type defined. "
                    "[per unit]"
                ),
                supports_series=False,
                requires_series=False,
                is_output_field=False,
            ),
            ParameterType(
                name="r",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="R",
                description=(
                    "Series resistance (per unit, using `s_nom` as base power and "
                    "`v_nom` as base voltage); must be non-zero for DC branch in "
                    "linear power flow. Series impedance $z = r + jx$ must be "
                    "non-zero for the non-linear power flow. Ignored if type defined. "
                    "[per unit]"
                ),
                supports_series=False,
                requires_series=False,
                is_output_field=False,
            ),
            ParameterType(
                name="g",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="G",
                description=(
                    "Shunt conductivity (per unit, using `s_nom` as base power and "
                    "`v_nom` as base voltage). Ignored if type defined. [per unit]"
                ),
                supports_series=False,
                requires_series=False,
                is_output_field=False,
            ),
            ParameterType(
                name="b",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="B",
                description=(
                    "Shunt susceptance (per unit, using `s_nom` as base power and "
                    "`v_nom` as base voltage). Ignored if type defined. [per unit]"
                ),
                supports_series=False,
                requires_series=False,
                is_output_field=False,
            ),
            ParameterType(
                name="s_nom",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="S Nom",
                description=(
                    "Limit of apparent power which can pass through branch in either "
                    "direction. Ignored if `s_nom_extendable=True`. [MVA]"
                ),
                supports_series=False,
                requires_series=False,
                is_output_field=False,
            ),
            ParameterType(
                name="s_nom_mod",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="S Nom Mod",
                description=(
                    "Modular unit size of transformer expansion of `s_nom`. "
                    "Introduces integer variables. [MVA]"
                ),
                supports_series=False,
                requires_series=False,
                is_output_field=False,
            ),
            ParameterType(
                name="s_nom_extendable",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.BOOL,
                display_name="S Nom Extendable",
                description=("Switch to allow capacity `s_nom` to be extended in optimisation."),
                supports_series=False,
                requires_series=False,
                is_output_field=False,
            ),
            ParameterType(
                name="s_nom_min",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="S Nom Min",
                description=(
                    "If `s_nom_extendable=True`, set the minimum value of `s_nom_opt`. [MVA]"
                ),
                supports_series=False,
                requires_series=False,
                is_output_field=False,
            ),
            ParameterType(
                name="s_nom_max",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="S Nom Max",
                description=(
                    "If `s_nom_extendable=True`, set the maximum value of `s_nom_opt`. [MVA]"
                ),
                supports_series=False,
                requires_series=False,
                is_output_field=False,
            ),
            ParameterType(
                name="s_nom_set",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="S Nom Set",
                description=(
                    "If `s_nom` is extendable in optimization, set the value of `s_nom_opt`. [MVA]"
                ),
                supports_series=False,
                requires_series=False,
                is_output_field=False,
            ),
            ParameterType(
                name="s_max_pu",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="S Max Pu",
                description=(
                    "The maximum allowed absolute flow per unit of `s_nom` for the "
                    "oprimisation. [per unit] A static scalar, or a per-timestep "
                    "series with one value per timestep."
                ),
                supports_series=True,
                requires_series=False,
                is_output_field=False,
            ),
            ParameterType(
                name="capital_cost",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="Capital Cost",
                description=(
                    "Fixed period costs of extending `s_nom` by 1 MVA (e.g. "
                    "annuitized investment costs). Used directly unless "
                    "`overnight_cost` is specified. [currency/MVA]"
                ),
                supports_series=False,
                requires_series=False,
                is_output_field=False,
            ),
            ParameterType(
                name="overnight_cost",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="Overnight Cost",
                description=(
                    "Overnight (upfront) investment cost per MVA. If specified, PyPSA "
                    "calculates annuity using `discount_rate` and `lifetime`. Takes "
                    "precedence over `capital_cost`. [currency/MVA]"
                ),
                supports_series=False,
                requires_series=False,
                is_output_field=False,
            ),
            ParameterType(
                name="discount_rate",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="Discount Rate",
                description=(
                    "Discount rate for annuity calculation when using "
                    "`overnight_cost`. Supports 0% rate (simple depreciation). [per "
                    "unit]"
                ),
                supports_series=False,
                requires_series=False,
                is_output_field=False,
            ),
            ParameterType(
                name="fom_cost",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="Fom Cost",
                description=(
                    "Fixed period operation and maintenance costs, added to "
                    "annuitized investment cost. [currency/MVA]"
                ),
                supports_series=False,
                requires_series=False,
                is_output_field=False,
            ),
            ParameterType(
                name="num_parallel",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="Num Parallel",
                description=(
                    "When `type` is set, this is the number of parallel transformers "
                    '(can also be fractional). If `type` is empty "" this value is '
                    "ignored."
                ),
                supports_series=False,
                requires_series=False,
                is_output_field=False,
            ),
            ParameterType(
                name="tap_ratio",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="Tap Ratio",
                description=(
                    "Ratio of per unit voltages at each bus for tap changed. Ignored "
                    "if type defined. [per unit]"
                ),
                supports_series=False,
                requires_series=False,
                is_output_field=False,
            ),
            ParameterType(
                name="tap_side",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.INT,
                display_name="Tap Side",
                description=(
                    "Defines if tap changer is modelled at the primary 0 side "
                    "(usually high-voltage) or the secondary 1 side (usually low "
                    "voltage) (must be 0 or 1, defaults to 0). Ignored if type "
                    "defined."
                ),
                supports_series=False,
                requires_series=False,
                is_output_field=False,
            ),
            ParameterType(
                name="tap_position",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.INT,
                display_name="Tap Position",
                description=(
                    "If the transformer has a `type`, the absolute tap position on "
                    "the same scale as `tap_min`/`tap_neutral`/`tap_max`. The "
                    "off-nominal voltage ratio is computed from the offset to "
                    "`tap_neutral`, so the nominal ratio (`tap_ratio` = 1) is "
                    "obtained when `tap_position == tap_neutral`."
                ),
                supports_series=False,
                requires_series=False,
                is_output_field=False,
            ),
            ParameterType(
                name="phase_shift",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="Phase Shift",
                description="Voltage phase angle shift. Ignored if type defined. [Degrees]",
                supports_series=False,
                requires_series=False,
                is_output_field=False,
            ),
            ParameterType(
                name="active",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.BOOL,
                display_name="Active",
                description="Whether to consider the component in optimisation or not",
                supports_series=False,
                requires_series=False,
                is_output_field=False,
            ),
            ParameterType(
                name="build_year",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.INT,
                display_name="Build Year",
                description="Build year of transformer. [year]",
                supports_series=False,
                requires_series=False,
                is_output_field=False,
            ),
            ParameterType(
                name="lifetime",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="Lifetime",
                description="Lifetime of transformer. [years]",
                supports_series=False,
                requires_series=False,
                is_output_field=False,
            ),
            ParameterType(
                name="v_ang_min",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="V Ang Min",
                description=(
                    "Minimum voltage angle difference across the "
                    "transformer.Placeholder attribute not currently used. [Degrees]"
                ),
                supports_series=False,
                requires_series=False,
                is_output_field=False,
            ),
            ParameterType(
                name="v_ang_max",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="V Ang Max",
                description=(
                    "Maximum voltage angle difference across the "
                    "transformer.Placeholder attribute not currently used. [Degrees]"
                ),
                supports_series=False,
                requires_series=False,
                is_output_field=False,
            ),
            ParameterType(
                name="sub_network",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.STRING,
                display_name="Sub Network",
                description=(
                    "Name of connected sub-network to which transformer belongs, as "
                    "calculated by `n.determine_network_topology()`. Do not set by "
                    "hand."
                ),
                supports_series=False,
                requires_series=False,
                is_output_field=True,
            ),
            ParameterType(
                name="p0",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="P0",
                description=(
                    "Active power at `bus0` (positive if branch is withdrawing power "
                    "from `bus0`). [MW]"
                ),
                supports_series=True,
                requires_series=True,
                is_output_field=True,
            ),
            ParameterType(
                name="q0",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="Q0",
                description=(
                    "Reactive power at `bus0` (positive if branch is withdrawing "
                    "power from `bus0`). [MVar]"
                ),
                supports_series=True,
                requires_series=True,
                is_output_field=True,
            ),
            ParameterType(
                name="p1",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="P1",
                description=(
                    "Active power at `bus1` (positive if branch is withdrawing power "
                    "from `bus1`). [MW]"
                ),
                supports_series=True,
                requires_series=True,
                is_output_field=True,
            ),
            ParameterType(
                name="q1",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="Q1",
                description=(
                    "Reactive power at `bus1` (positive if branch is withdrawing "
                    "power from `bus1`). [MVar]"
                ),
                supports_series=True,
                requires_series=True,
                is_output_field=True,
            ),
            ParameterType(
                name="x_pu",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="X Pu",
                description=(
                    "Per unit series reactance rescaled to a 1 MVA base power by "
                    "`n.calculate_dependent_values()` from `x` via `x_pu = x / "
                    "s_nom`. [per unit]"
                ),
                supports_series=False,
                requires_series=False,
                is_output_field=True,
            ),
            ParameterType(
                name="r_pu",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="R Pu",
                description=(
                    "Per unit series resistance rescaled to a 1 MVA base power by "
                    "`n.calculate_dependent_values()` from `r` via `r_pu = r / "
                    "s_nom`. [per unit]"
                ),
                supports_series=False,
                requires_series=False,
                is_output_field=True,
            ),
            ParameterType(
                name="g_pu",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="G Pu",
                description=(
                    "Per unit shunt conductivity rescaled to a 1 MVA base power by "
                    "`n.calculate_dependent_values()` from `g` via `g_pu = g * "
                    "s_nom`. [per unit]"
                ),
                supports_series=False,
                requires_series=False,
                is_output_field=True,
            ),
            ParameterType(
                name="b_pu",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="B Pu",
                description=(
                    "Per unit shunt susceptance rescaled to a 1 MVA base power by "
                    "`n.calculate_dependent_values()` from `b` via `b_pu = b * "
                    "s_nom`. [per unit]"
                ),
                supports_series=False,
                requires_series=False,
                is_output_field=True,
            ),
            ParameterType(
                name="x_pu_eff",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="X Pu Eff",
                description=(
                    "Effective per unit series reactance for linear power flow, "
                    "calculated by `n.calculate_dependent_values()` from `x_pu` and "
                    "`tap_ratio` via `x_pu_eff = x_pu * tap_ratio`. [per unit]"
                ),
                supports_series=False,
                requires_series=False,
                is_output_field=True,
            ),
            ParameterType(
                name="r_pu_eff",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="R Pu Eff",
                description=(
                    "Effective per unit series resistance for linear power flow, "
                    "calculated by `n.calculate_dependent_values()` from `r_pu` and "
                    "`tap_ratio` via `r_pu_eff = r_pu * tap_ratio`. [per unit]"
                ),
                supports_series=False,
                requires_series=False,
                is_output_field=True,
            ),
            ParameterType(
                name="s_nom_opt",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="S Nom Opt",
                description="Optimised nominal capacity for apparent power. [MVA]",
                supports_series=False,
                requires_series=False,
                is_output_field=True,
            ),
            ParameterType(
                name="mu_lower",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="Mu Lower",
                description=(
                    "Shadow price of lower `s_nom` limit. Always non-negative. [currency/MVA]"
                ),
                supports_series=True,
                requires_series=True,
                is_output_field=True,
            ),
            ParameterType(
                name="mu_upper",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="Mu Upper",
                description=(
                    "Shadow price of upper `s_nom` limit. Always non-negative. [currency/MVA]"
                ),
                supports_series=True,
                requires_series=True,
                is_output_field=True,
            ),
        ),
    ),
    ComponentType(
        name="TransformerType",
        framework_name=FRAMEWORK_NAME,
        list_name="transformer_types",
        description="Standard 2-winding transformer types.",  # noqa: E501
        parameter_types=(
            ParameterType(
                name="f_nom",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="F Nom",
                description="Nominal frequency [Hz]",
                supports_series=False,
                requires_series=False,
                is_output_field=False,
            ),
            ParameterType(
                name="s_nom",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="S Nom",
                description="Rated apparent power [MVA]",
                supports_series=False,
                requires_series=False,
                is_output_field=False,
            ),
            ParameterType(
                name="v_nom_0",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="V Nom 0",
                description="Nominal voltage on high voltage side [kV]",
                supports_series=False,
                requires_series=False,
                is_output_field=False,
            ),
            ParameterType(
                name="v_nom_1",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="V Nom 1",
                description="Nominal voltage on low voltage side [kV]",
                supports_series=False,
                requires_series=False,
                is_output_field=False,
            ),
            ParameterType(
                name="vsc",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="Vsc",
                description="Short circuit voltage [Percent]",
                supports_series=False,
                requires_series=False,
                is_output_field=False,
            ),
            ParameterType(
                name="vscr",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="Vscr",
                description="Real part of short circuit voltage [Percent]",
                supports_series=False,
                requires_series=False,
                is_output_field=False,
            ),
            ParameterType(
                name="pfe",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="Pfe",
                description="No load (open circuit) iron losses [kW]",
                supports_series=False,
                requires_series=False,
                is_output_field=False,
            ),
            ParameterType(
                name="i0",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="I0",
                description="No load (open circuit) current [Percent]",
                supports_series=False,
                requires_series=False,
                is_output_field=False,
            ),
            ParameterType(
                name="phase_shift",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="Phase Shift",
                description="Phase shift angle [Degrees]",
                supports_series=False,
                requires_series=False,
                is_output_field=False,
            ),
            ParameterType(
                name="tap_side",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.INT,
                display_name="Tap Side",
                description=(
                    "Defines if tap changer is modelled at the primary 0 side "
                    "(usually high-voltage) or the secondary 1 side (usually low "
                    "voltage) (must be 0 or 1, defaults to 0)"
                ),
                supports_series=False,
                requires_series=False,
                is_output_field=False,
            ),
            ParameterType(
                name="tap_neutral",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.INT,
                display_name="Tap Neutral",
                description=(
                    "Rated tap position, i.e. position at which the winding ratio "
                    "corresponds to the ratio of the rated voltages"
                ),
                supports_series=False,
                requires_series=False,
                is_output_field=False,
            ),
            ParameterType(
                name="tap_min",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.INT,
                display_name="Tap Min",
                description="Minimum tap position",
                supports_series=False,
                requires_series=False,
                is_output_field=False,
            ),
            ParameterType(
                name="tap_max",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.INT,
                display_name="Tap Max",
                description="Maximum tap position",
                supports_series=False,
                requires_series=False,
                is_output_field=False,
            ),
            ParameterType(
                name="tap_step",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="Tap Step",
                description="Tap step size in percentage of voltage change [Percent]",
                supports_series=False,
                requires_series=False,
                is_output_field=False,
            ),
            ParameterType(
                name="references",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.STRING,
                display_name="References",
                description="References for electrical parameters",
                supports_series=False,
                requires_series=False,
                is_output_field=False,
            ),
        ),
    ),
)

__all__ = [
    "Bus",
    "Carrier",
    "Generator",
    "GlobalConstraint",
    "Line",
    "LineType",
    "Link",
    "Load",
    "Process",
    "Shape",
    "ShuntImpedance",
    "StorageUnit",
    "Store",
    "Transformer",
    "TransformerType",
    "Component",
]
