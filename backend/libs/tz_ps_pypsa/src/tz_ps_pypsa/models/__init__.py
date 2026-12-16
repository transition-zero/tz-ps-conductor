# GENERATED FILE -- DO NOT EDIT.
# Projected from the component registry by backend/ci_scripts/generate_pydantic_models.py.
# Registry source: PyPSA/PyPSA v1.4.0
# Registry hash: sha256:e03de890f10b2259173e80b5571c691871583d3df1dd1bbcc633894a30d3c38f
# Regenerate with `make models`; CI runs `make models-check`.

"""Generated component models and their discriminated union."""

from __future__ import annotations

from typing import Annotated, Any, TypeAlias

from pydantic import Field, TypeAdapter
from tz_ps_models import (
    ComponentModel,
    ComponentType,
    ComponentTypeDisplay,
    ComponentTypeSection,
    PortFamily,
    TypeGlyph,
    TypeSection,
    TypeVisibility,
)
from tz_ps_models.expressions import AttributeKind
from tz_ps_models.parameter import (
    CurveSupport,
    FieldReference,
    ParameterGroup,
    ParameterType,
    ReferenceKind,
    ReferenceStrength,
    SeriesSupport,
    ValueType,
)
from tz_ps_models.solve_options import SolveOptionChoice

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


def parse_component(metadata: dict[str, Any]) -> ComponentModel:
    return _COMPONENT_ADAPTER.validate_python(metadata)


component_types = (
    ComponentType(
        name="Bus",
        framework_name=FRAMEWORK_NAME,
        url_token="buses",
        description="Fundamental node where all components attach.",  # noqa: E501
        display=ComponentTypeDisplay(
            glyph=TypeGlyph.NODE,
            rank=10,
            visibility=TypeVisibility.ALWAYS,
            section=ComponentTypeSection(slug=TypeSection.NODES, rank=10),
        ),
        parameter_types=(
            ParameterType(
                name="type",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.STRING,
                display_name="Type",
                description="Placeholder for bus type. Not implemented.",
                is_output_field=False,
                kind=AttributeKind.INPUT,
                required=False,
                group=ParameterGroup.BASICS,
            ),
            ParameterType(
                name="x",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="Longitude",
                description=(
                    "Longitude; the Spatial Reference System Identifier (SRID) is set in `n.srid`."
                ),
                is_output_field=False,
                kind=AttributeKind.INPUT,
                default=0,
                required=False,
                default_rank=3,
                group=ParameterGroup.BASICS,
            ),
            ParameterType(
                name="y",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="Latitude",
                description=(
                    "Latitude; the Spatial Reference System Identifier (SRID) is set in `n.srid`."
                ),
                is_output_field=False,
                kind=AttributeKind.INPUT,
                default=0,
                required=False,
                default_rank=4,
                group=ParameterGroup.BASICS,
            ),
            ParameterType(
                name="carrier",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.STRING,
                display_name="Carrier",
                description='Carrier, such as "AC", "DC", "heat" or "gas".',
                is_output_field=False,
                kind=AttributeKind.INPUT,
                default="AC",
                required=False,
                references=FieldReference(
                    kind=ReferenceKind.COMPONENT,
                    component_types=("Carrier",),
                    strength=ReferenceStrength.ADVISORY,
                ),
                default_rank=1,
                group=ParameterGroup.BASICS,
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
                is_output_field=False,
                kind=AttributeKind.INPUT,
                required=False,
                group=ParameterGroup.BASICS,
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
                is_output_field=False,
                kind=AttributeKind.INPUT,
                required=False,
                group=ParameterGroup.BASICS,
            ),
            ParameterType(
                name="sub_network",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.STRING,
                display_name="Sub-network",
                description=(
                    "Name of connected sub-network to which bus belongs. This "
                    "attribute is set by `n.determine_network_topology()`. Do not set "
                    "by hand."
                ),
                is_output_field=True,
                kind=AttributeKind.RESULT,
                required=False,
                group=ParameterGroup.BASICS,
            ),
            ParameterType(
                name="v_nom",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="Nominal voltage",
                description="Nominal voltage",
                is_output_field=False,
                kind=AttributeKind.INPUT,
                unit="kV",
                default=1,
                required=False,
                default_rank=2,
                group=ParameterGroup.ELECTRICAL,
            ),
            ParameterType(
                name="v_mag_pu_set",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="Set voltage magnitude",
                description=(
                    "Voltage magnitude set point, per unit of `v_nom`. A static "
                    "scalar, or a per-timestep series with one value per timestep."
                ),
                series_support=SeriesSupport.OPTIONAL,
                is_output_field=False,
                kind=AttributeKind.INPUT,
                unit="per unit",
                default=1,
                required=False,
                group=ParameterGroup.ELECTRICAL,
            ),
            ParameterType(
                name="v_mag_pu_min",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="Min voltage magnitude",
                description=(
                    "Minimum desired voltage, per unit of `v_nom`. Placeholder "
                    "attribute not currently used by any functions."
                ),
                is_output_field=False,
                kind=AttributeKind.INPUT,
                unit="per unit",
                default=0,
                required=False,
                group=ParameterGroup.ELECTRICAL,
            ),
            ParameterType(
                name="v_mag_pu_max",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="Max voltage magnitude",
                description=(
                    "Maximum desired voltage, per unit of `v_nom`.  Placeholder "
                    "attribute not currently used by any functions."
                ),
                is_output_field=False,
                kind=AttributeKind.INPUT,
                unit="per unit",
                default="Infinity",
                required=False,
                group=ParameterGroup.ELECTRICAL,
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
                is_output_field=True,
                kind=AttributeKind.RESULT,
                default="PQ",
                required=False,
                group=ParameterGroup.ELECTRICAL,
            ),
            ParameterType(
                name="generator",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.STRING,
                display_name="Generator",
                description="Name of slack generator attached to slack bus.",
                is_output_field=True,
                kind=AttributeKind.RESULT,
                required=False,
                group=ParameterGroup.ELECTRICAL,
            ),
            ParameterType(
                name="p",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="Active power",
                description="active power at bus (positive if net generation at bus)",
                series_support=SeriesSupport.REQUIRED,
                is_output_field=True,
                kind=AttributeKind.RESULT,
                unit="MW",
                default=0.0,
                required=False,
                default_rank=2,
                group=ParameterGroup.RESULTS,
            ),
            ParameterType(
                name="q",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="Reactive power",
                description="reactive power (positive if net generation at bus)",
                series_support=SeriesSupport.REQUIRED,
                is_output_field=True,
                kind=AttributeKind.RESULT,
                unit="MVar",
                default=0.0,
                required=False,
                group=ParameterGroup.RESULTS,
            ),
            ParameterType(
                name="v_mag_pu",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="Voltage magnitude",
                description="Voltage magnitude, per unit of `v_nom`",
                series_support=SeriesSupport.REQUIRED,
                is_output_field=True,
                kind=AttributeKind.RESULT,
                unit="per unit",
                default=1.0,
                required=False,
                group=ParameterGroup.RESULTS,
            ),
            ParameterType(
                name="v_ang",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="Voltage angle",
                description="Voltage angle",
                series_support=SeriesSupport.REQUIRED,
                is_output_field=True,
                kind=AttributeKind.RESULT,
                unit="radians",
                default=0.0,
                required=False,
                group=ParameterGroup.RESULTS,
            ),
            ParameterType(
                name="marginal_price",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="Marginal price",
                description=(
                    "Shadow price from energy balance constraint. On a network with "
                    "stochastic scenarios, the shadow price of each stochastic "
                    "scenario is multiplied by the weight of that stochastic "
                    "scenario."
                ),
                series_support=SeriesSupport.REQUIRED,
                is_output_field=True,
                kind=AttributeKind.RESULT,
                unit="currency/MWh",
                default=0.0,
                required=False,
                default_rank=1,
                group=ParameterGroup.RESULTS,
            ),
        ),
    ),
    ComponentType(
        name="Carrier",
        framework_name=FRAMEWORK_NAME,
        url_token="carriers",
        description='Energy carriers of buses (e.g. "AC" for alternating current, "DC" for direct current, "hydrogen", or "heat") or technologies of other components (e.g. "wind", "gas turbine", "electrolyser", or "heat pump")',  # noqa: E501
        display=ComponentTypeDisplay(
            glyph=TypeGlyph.CARRIER,
            rank=90,
            visibility=TypeVisibility.ALWAYS,
            section=ComponentTypeSection(slug=TypeSection.NETWORK, rank=50),
        ),
        parameter_types=(
            ParameterType(
                name="color",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.STRING,
                display_name="Colour",
                description=(
                    "Color for plotting (e.g. `matplotlib` [named "
                    "colors](https://matplotlib.org/stable/gallery/color/named_colors.html) "
                    'or hexadecimal color codes like "#AB9812")'
                ),
                is_output_field=False,
                kind=AttributeKind.INPUT,
                required=False,
                default_rank=3,
                group=ParameterGroup.BASICS,
            ),
            ParameterType(
                name="nice_name",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.STRING,
                display_name="Display name",
                description=(
                    "Descriptive name for statistics and visualisations (e.g. "
                    '"Natural Gas" for carrier `gas`)'
                ),
                is_output_field=False,
                kind=AttributeKind.INPUT,
                required=False,
                default_rank=2,
                group=ParameterGroup.BASICS,
            ),
            ParameterType(
                name="max_growth",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="Max growth",
                description="Maximum new installed capacity per investment period",
                is_output_field=False,
                kind=AttributeKind.INPUT,
                unit="MW",
                default="Infinity",
                required=False,
                group=ParameterGroup.CAPACITY,
            ),
            ParameterType(
                name="max_relative_growth",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="Max relative growth",
                description=(
                    "Maximum capacity ratio for new installed capacity per investment period"
                ),
                is_output_field=False,
                kind=AttributeKind.INPUT,
                default=0,
                required=False,
                group=ParameterGroup.CAPACITY,
            ),
            ParameterType(
                name="co2_emissions",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="CO2 emissions",
                description=(
                    "Emissions in tCO~2~ per MWh of primary energy (e.g. methane has "
                    "0.2 tCO~2~/MWh~thermal~)."
                ),
                is_output_field=False,
                kind=AttributeKind.INPUT,
                unit="tonnes/MWh",
                default=0,
                required=False,
                default_rank=1,
                group=ParameterGroup.EMISSIONS,
            ),
        ),
    ),
    ComponentType(
        name="Generator",
        framework_name=FRAMEWORK_NAME,
        url_token="generators",
        description="Power generator for the bus carrier it attaches to.",  # noqa: E501
        display=ComponentTypeDisplay(
            glyph=TypeGlyph.GENERATOR,
            rank=50,
            visibility=TypeVisibility.ALWAYS,
            section=ComponentTypeSection(slug=TypeSection.SUPPLY_AND_DEMAND, rank=30),
        ),
        parameter_types=(
            ParameterType(
                name="bus",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.STRING,
                display_name="Bus",
                description="Name of bus to which generator is attached",
                is_output_field=False,
                kind=AttributeKind.INPUT,
                required=True,
                references=FieldReference(
                    kind=ReferenceKind.COMPONENT,
                    component_types=("Bus",),
                    strength=ReferenceStrength.REQUIRED,
                ),
                default_rank=1,
                group=ParameterGroup.BASICS,
            ),
            ParameterType(
                name="type",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.STRING,
                display_name="Type",
                description="Placeholder for generator type. Not implemented.",
                is_output_field=False,
                kind=AttributeKind.INPUT,
                required=False,
                group=ParameterGroup.BASICS,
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
                is_output_field=False,
                kind=AttributeKind.INPUT,
                default=1,
                required=False,
                group=ParameterGroup.BASICS,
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
                is_output_field=False,
                kind=AttributeKind.INPUT,
                required=False,
                references=FieldReference(
                    kind=ReferenceKind.COMPONENT,
                    component_types=("Carrier",),
                    strength=ReferenceStrength.ADVISORY,
                ),
                default_rank=2,
                group=ParameterGroup.BASICS,
            ),
            ParameterType(
                name="active",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.BOOL,
                display_name="Active",
                description="Whether to consider the component in optimization or not",
                is_output_field=False,
                kind=AttributeKind.INPUT,
                default=True,
                required=False,
                group=ParameterGroup.BASICS,
            ),
            ParameterType(
                name="weight",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="Clustering weight",
                description="Weighting of a generator. Only used for network clustering.",
                is_output_field=False,
                kind=AttributeKind.INPUT,
                default=1,
                required=False,
                group=ParameterGroup.BASICS,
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
                is_output_field=False,
                kind=AttributeKind.INPUT,
                default="PQ",
                required=False,
                group=ParameterGroup.ELECTRICAL,
            ),
            ParameterType(
                name="q_set",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="Set reactive power",
                description=(
                    "Reactive power set point (for power flow) A static scalar, or a "
                    "per-timestep series with one value per timestep."
                ),
                series_support=SeriesSupport.OPTIONAL,
                is_output_field=False,
                kind=AttributeKind.INPUT,
                unit="MVar",
                default=0.0,
                required=False,
                group=ParameterGroup.ELECTRICAL,
            ),
            ParameterType(
                name="q",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="Reactive power",
                description="Reactive power (positive if net generation)",
                series_support=SeriesSupport.REQUIRED,
                is_output_field=True,
                kind=AttributeKind.RESULT,
                unit="MVar",
                default=0.0,
                required=False,
                group=ParameterGroup.ELECTRICAL,
                paired_input="q_set",
            ),
            ParameterType(
                name="p_nom",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="Capacity",
                description=(
                    "Nominal power for limits  on `p` in optimization. Ignored if "
                    "`p_nom_extendable=True`."
                ),
                is_output_field=False,
                kind=AttributeKind.VARIABLE,
                unit="MW",
                default=0,
                required=False,
                default_rank=3,
                group=ParameterGroup.CAPACITY,
            ),
            ParameterType(
                name="p_nom_opt",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="Optimised capacity",
                description="Optimised nominal capacity.",
                is_output_field=True,
                kind=AttributeKind.RESULT,
                unit="MW",
                default=0.0,
                required=False,
                default_rank=2,
                group=ParameterGroup.CAPACITY,
                paired_input="p_nom",
            ),
            ParameterType(
                name="p_nom_mod",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="Module size",
                description=(
                    "Nominal power of the generator module (e.g. fixed unit size of a "
                    "nuclear power plant). Introduces integer variables if set."
                ),
                is_output_field=False,
                kind=AttributeKind.INPUT,
                unit="MW",
                default=0,
                required=False,
                group=ParameterGroup.CAPACITY,
            ),
            ParameterType(
                name="p_nom_extendable",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.BOOL,
                display_name="Extendable",
                description=("Switch to allow capacity `p_nom` to be extended in optimization."),
                is_output_field=False,
                kind=AttributeKind.INPUT,
                default=False,
                required=False,
                default_rank=4,
                group=ParameterGroup.CAPACITY,
            ),
            ParameterType(
                name="p_nom_min",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="Min capacity",
                description=("If `p_nom` is extendable in optimization, set its minimum value."),
                is_output_field=False,
                kind=AttributeKind.INPUT,
                unit="MW",
                default=0,
                required=False,
                group=ParameterGroup.CAPACITY,
            ),
            ParameterType(
                name="p_nom_max",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="Max capacity",
                description=(
                    "If `p_nom` is extendable in optimization, set its maximum value "
                    "(e.g. limited by technical potential)."
                ),
                is_output_field=False,
                kind=AttributeKind.INPUT,
                unit="MW",
                default="Infinity",
                required=False,
                default_rank=5,
                group=ParameterGroup.CAPACITY,
            ),
            ParameterType(
                name="p_nom_set",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="Fixed capacity",
                description="If `p_nom` is extendable in optimization, set its value.",
                is_output_field=False,
                kind=AttributeKind.INPUT,
                unit="MW",
                required=False,
                group=ParameterGroup.CAPACITY,
            ),
            ParameterType(
                name="build_year",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.INT,
                display_name="Build year",
                description="Build year of the generator.",
                is_output_field=False,
                kind=AttributeKind.INPUT,
                unit="year",
                default=0,
                required=False,
                group=ParameterGroup.CAPACITY,
            ),
            ParameterType(
                name="lifetime",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="Lifetime",
                description="Lifetime of the generator.",
                is_output_field=False,
                kind=AttributeKind.INPUT,
                unit="years",
                default="Infinity",
                required=False,
                group=ParameterGroup.CAPACITY,
            ),
            ParameterType(
                name="marginal_cost",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="Marginal cost",
                description=(
                    "Marginal cost of production of 1 MWh. A static scalar, or a "
                    "per-timestep series with one value per timestep."
                ),
                series_support=SeriesSupport.OPTIONAL,
                is_output_field=False,
                kind=AttributeKind.INPUT,
                unit="currency/MWh",
                default=0.0,
                required=False,
                curve=CurveSupport(x="p_pu", scaled_by="p_nom"),
                default_rank=7,
                group=ParameterGroup.COSTS,
            ),
            ParameterType(
                name="marginal_cost_piecewise_opt",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="Marginal Cost Piecewise Opt",
                description="Optimised marginal cost when using piecewise linearisation.",
                series_support=SeriesSupport.REQUIRED,
                is_output_field=True,
                kind=AttributeKind.RESULT,
                unit="currency/MWh",
                default=0.0,
                required=False,
                group=ParameterGroup.COSTS,
                paired_input="marginal_cost",
            ),
            ParameterType(
                name="marginal_cost_quadratic",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="Quadratic marginal cost",
                description=(
                    "Quadratic marginal cost of production of 1 MWh. A static scalar, "
                    "or a per-timestep series with one value per timestep."
                ),
                series_support=SeriesSupport.OPTIONAL,
                is_output_field=False,
                kind=AttributeKind.INPUT,
                unit="currency/MW\u00b2h",
                default=0.0,
                required=False,
                default_rank=8,
                group=ParameterGroup.COSTS,
            ),
            ParameterType(
                name="capital_cost",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="Capital cost",
                description=(
                    "Fixed period costs of extending `p_nom` by 1 MW (e.g. annuitized "
                    "investment costs). Used directly in optimization unless "
                    "`overnight_cost` is specified."
                ),
                is_output_field=False,
                kind=AttributeKind.INPUT,
                unit="currency/MW",
                default=0,
                required=False,
                curve=CurveSupport(x="p_nom"),
                default_rank=6,
                group=ParameterGroup.COSTS,
            ),
            ParameterType(
                name="capital_cost_piecewise_opt",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="Capital Cost Piecewise Opt",
                description="Optimised capital cost when using piecewise linearisation.",
                is_output_field=True,
                kind=AttributeKind.RESULT,
                unit="currency/MW",
                default=0.0,
                required=False,
                group=ParameterGroup.COSTS,
                paired_input="capital_cost",
            ),
            ParameterType(
                name="overnight_cost",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="Overnight cost",
                description=(
                    "Overnight (upfront) investment cost per MW. If specified, PyPSA "
                    "calculates annuity using `discount_rate` and `lifetime`. Takes "
                    "precedence over `capital_cost`."
                ),
                is_output_field=False,
                kind=AttributeKind.INPUT,
                unit="currency/MW",
                default="NaN",
                required=False,
                group=ParameterGroup.COSTS,
            ),
            ParameterType(
                name="discount_rate",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="Discount rate",
                description=(
                    "Discount rate for annuity calculation when using "
                    "`overnight_cost`. Supports 0% rate (simple depreciation)."
                ),
                is_output_field=False,
                kind=AttributeKind.INPUT,
                unit="per unit",
                default="NaN",
                required=False,
                group=ParameterGroup.COSTS,
            ),
            ParameterType(
                name="fom_cost",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="Fixed O&M cost",
                description=(
                    "Fixed period operation and maintenance costs per MW, added to "
                    "annuitized investment cost."
                ),
                is_output_field=False,
                kind=AttributeKind.INPUT,
                unit="currency/MW",
                default=0,
                required=False,
                group=ParameterGroup.COSTS,
            ),
            ParameterType(
                name="p_min_pu",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="Min output",
                description=(
                    "The minimum output for each snapshot per unit of `p_nom` for the "
                    "optimization (e.g. a minimal dispatch level for conventional "
                    "power plants). Note that if `committable=False` and "
                    "`p_min_pu>0`, this represents a must-run condition. A static "
                    "scalar, or a per-timestep series with one value per timestep."
                ),
                series_support=SeriesSupport.OPTIONAL,
                is_output_field=False,
                kind=AttributeKind.INPUT,
                unit="per unit",
                default=0.0,
                required=False,
                default_rank=11,
                group=ParameterGroup.OPERATION,
            ),
            ParameterType(
                name="mu_lower",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="Mu Lower",
                description=(
                    "Shadow price of lower `p_nom` limit. On a network with "
                    "stochastic scenarios, the shadow price of each stochastic "
                    "scenario is multiplied by the weight of that stochastic "
                    "scenario."
                ),
                series_support=SeriesSupport.REQUIRED,
                is_output_field=True,
                kind=AttributeKind.RESULT,
                unit="currency/MWh",
                required=False,
                group=ParameterGroup.OPERATION,
                paired_input="p_min_pu",
            ),
            ParameterType(
                name="p_max_pu",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="Availability",
                description=(
                    "The maximum output for each snapshot per unit of `p_nom` for the "
                    "optimization (e.g. changing availability of renewable generators "
                    "due to weather conditions or a de-rating of conventional power "
                    "plants). A static scalar, or a per-timestep series with one "
                    "value per timestep."
                ),
                series_support=SeriesSupport.OPTIONAL,
                is_output_field=False,
                kind=AttributeKind.INPUT,
                unit="per unit",
                default=1,
                required=False,
                default_rank=10,
                group=ParameterGroup.OPERATION,
            ),
            ParameterType(
                name="mu_upper",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="Mu Upper",
                description=(
                    "Shadow price of upper `p_nom` limit. On a network with "
                    "stochastic scenarios, the shadow price of each stochastic "
                    "scenario is multiplied by the weight of that stochastic "
                    "scenario."
                ),
                series_support=SeriesSupport.REQUIRED,
                is_output_field=True,
                kind=AttributeKind.RESULT,
                unit="currency/MWh",
                required=False,
                group=ParameterGroup.OPERATION,
                paired_input="p_max_pu",
            ),
            ParameterType(
                name="p_set",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="Set output",
                description=(
                    "Active power set point (for optimisation and power flow) A "
                    "static scalar, or a per-timestep series with one value per "
                    "timestep."
                ),
                series_support=SeriesSupport.OPTIONAL,
                is_output_field=False,
                kind=AttributeKind.INPUT,
                unit="MW",
                required=False,
                group=ParameterGroup.OPERATION,
            ),
            ParameterType(
                name="p",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="Active power",
                description="Active power at bus (positive if net generation)",
                series_support=SeriesSupport.REQUIRED,
                is_output_field=True,
                kind=AttributeKind.VARIABLE,
                unit="MW",
                default=0.0,
                required=False,
                default_rank=1,
                group=ParameterGroup.OPERATION,
                paired_input="p_set",
            ),
            ParameterType(
                name="mu_p_set",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="Mu P Set",
                description=(
                    "Shadow price of fixed power generation `p_set`. On a network "
                    "with stochastic scenarios, the shadow price of each stochastic "
                    "scenario is multiplied by the weight of that stochastic "
                    "scenario."
                ),
                series_support=SeriesSupport.REQUIRED,
                is_output_field=True,
                kind=AttributeKind.RESULT,
                unit="currency/MWh",
                required=False,
                group=ParameterGroup.OPERATION,
                paired_input="p_set",
            ),
            ParameterType(
                name="p_init",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="Initial output",
                description=(
                    "Active power used as a starting point for limiting the ramp in "
                    "the very first snapshot (for optimisation)"
                ),
                is_output_field=False,
                kind=AttributeKind.INPUT,
                unit="MW",
                required=False,
                group=ParameterGroup.OPERATION,
            ),
            ParameterType(
                name="e_sum_min",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="Min total energy",
                description=(
                    "The minimum total energy produced during a single optimization horizon."
                ),
                is_output_field=False,
                kind=AttributeKind.INPUT,
                unit="MWh",
                default="-Infinity",
                required=False,
                group=ParameterGroup.OPERATION,
            ),
            ParameterType(
                name="e_sum_max",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="Max total energy",
                description=(
                    "The maximum total energy produced during a single optimization horizon."
                ),
                is_output_field=False,
                kind=AttributeKind.INPUT,
                unit="MWh",
                default="Infinity",
                required=False,
                group=ParameterGroup.OPERATION,
            ),
            ParameterType(
                name="efficiency",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="Efficiency",
                description=(
                    "Ratio output and primary energy carrier input (e.g. 0.4 "
                    "MWh~elec~/MWh~fuel~). This is required for global constraints on "
                    "primary energy in optimization. A static scalar, or a "
                    "per-timestep series with one value per timestep."
                ),
                series_support=SeriesSupport.OPTIONAL,
                is_output_field=False,
                kind=AttributeKind.INPUT,
                unit="per unit",
                default=1,
                required=False,
                curve=CurveSupport(x="p_pu", scaled_by="p_nom", one_sign=True),
                default_rank=9,
                group=ParameterGroup.OPERATION,
            ),
            ParameterType(
                name="ramp_limit_up",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="Ramp limit up",
                description=(
                    "Maximum active power increase from one snapshot to the next, per "
                    "unit of the nominal power. Ignored if NaN. Does not consider "
                    "snapshot weightings. A static scalar, or a per-timestep series "
                    "with one value per timestep."
                ),
                series_support=SeriesSupport.OPTIONAL,
                is_output_field=False,
                kind=AttributeKind.INPUT,
                unit="per unit",
                default="NaN",
                required=False,
                group=ParameterGroup.OPERATION,
            ),
            ParameterType(
                name="mu_ramp_limit_up",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="Mu Ramp Limit Up",
                description=(
                    "Shadow price of upper ramp up limit. On a network with "
                    "stochastic scenarios, the shadow price of each stochastic "
                    "scenario is multiplied by the weight of that stochastic "
                    "scenario."
                ),
                series_support=SeriesSupport.REQUIRED,
                is_output_field=True,
                kind=AttributeKind.RESULT,
                unit="currency/MWh",
                required=False,
                group=ParameterGroup.OPERATION,
                paired_input="ramp_limit_up",
            ),
            ParameterType(
                name="ramp_limit_down",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="Ramp limit down",
                description=(
                    "Maximum active power decrease from one snapshot to the next, per "
                    "unit of the nominal power. Ignored if NaN. Does not consider "
                    "snapshot weightings. A static scalar, or a per-timestep series "
                    "with one value per timestep."
                ),
                series_support=SeriesSupport.OPTIONAL,
                is_output_field=False,
                kind=AttributeKind.INPUT,
                unit="per unit",
                default="NaN",
                required=False,
                group=ParameterGroup.OPERATION,
            ),
            ParameterType(
                name="mu_ramp_limit_down",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="Mu Ramp Limit Down",
                description=(
                    "Shadow price of lower ramp down limit. On a network with "
                    "stochastic scenarios, the shadow price of each stochastic "
                    "scenario is multiplied by the weight of that stochastic "
                    "scenario."
                ),
                series_support=SeriesSupport.REQUIRED,
                is_output_field=True,
                kind=AttributeKind.RESULT,
                unit="currency/MWh",
                required=False,
                group=ParameterGroup.OPERATION,
                paired_input="ramp_limit_down",
            ),
            ParameterType(
                name="committable",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.BOOL,
                display_name="Committable",
                description="Apply unit commitment constraints.",
                is_output_field=False,
                kind=AttributeKind.INPUT,
                default=False,
                required=False,
                group=ParameterGroup.UNIT_COMMITMENT,
            ),
            ParameterType(
                name="start_up_cost",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="Start-up cost",
                description=(
                    "Cost to start up the generator. Only used if `committable=True`. "
                    "A static scalar, or a per-timestep series with one value per "
                    "timestep."
                ),
                series_support=SeriesSupport.OPTIONAL,
                is_output_field=False,
                kind=AttributeKind.INPUT,
                unit="currency",
                default=0,
                required=False,
                group=ParameterGroup.UNIT_COMMITMENT,
            ),
            ParameterType(
                name="shut_down_cost",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="Shut-down cost",
                description=(
                    "Cost to shut down the generator. Only used if "
                    "`committable=True`. A static scalar, or a per-timestep series "
                    "with one value per timestep."
                ),
                series_support=SeriesSupport.OPTIONAL,
                is_output_field=False,
                kind=AttributeKind.INPUT,
                unit="currency",
                default=0,
                required=False,
                group=ParameterGroup.UNIT_COMMITMENT,
            ),
            ParameterType(
                name="stand_by_cost",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="Stand-by cost",
                description=(
                    "Stand-by cost for running the generator. This cost is incurred "
                    "whenever the status is 1 (including when the dispatch decision "
                    "is zero). A static scalar, or a per-timestep series with one "
                    "value per timestep."
                ),
                series_support=SeriesSupport.OPTIONAL,
                is_output_field=False,
                kind=AttributeKind.INPUT,
                unit="currency/h",
                default=0.0,
                required=False,
                group=ParameterGroup.UNIT_COMMITMENT,
            ),
            ParameterType(
                name="min_up_time",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.INT,
                display_name="Min up time",
                description=(
                    "Minimum number of timesteps for status to be 1. Only used if "
                    "`committable=True`. Does not consider snapshot weightings."
                ),
                is_output_field=False,
                kind=AttributeKind.INPUT,
                unit="timesteps",
                default=0,
                required=False,
                group=ParameterGroup.UNIT_COMMITMENT,
            ),
            ParameterType(
                name="min_down_time",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.INT,
                display_name="Min down time",
                description=(
                    "Minimum number of timesteps for status to be 0. Only used if "
                    "`committable=True`. Does not consider snapshot weightings."
                ),
                is_output_field=False,
                kind=AttributeKind.INPUT,
                unit="timesteps",
                default=0,
                required=False,
                group=ParameterGroup.UNIT_COMMITMENT,
            ),
            ParameterType(
                name="up_time_before",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.INT,
                display_name="Up time before",
                description=(
                    "Number of timesteps that the generator was online before the "
                    "first optimized timestep. Replaced by the solved status if "
                    "earlier timesteps were already optimized. Only used if "
                    "`committable=True`. Does not consider snapshot weightings."
                ),
                is_output_field=False,
                kind=AttributeKind.INPUT,
                unit="timesteps",
                default=1,
                required=False,
                group=ParameterGroup.UNIT_COMMITMENT,
            ),
            ParameterType(
                name="down_time_before",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.INT,
                display_name="Down time before",
                description=(
                    "Number of timesteps that the generator was offline before the "
                    "first optimized timestep. Replaced by the solved status if "
                    "earlier timesteps were already optimized. Takes precedence over "
                    "`up_time_before` if positive. Only used if `committable=True`. "
                    "Does not consider snapshot weightings."
                ),
                is_output_field=False,
                kind=AttributeKind.INPUT,
                unit="timesteps",
                default=0,
                required=False,
                group=ParameterGroup.UNIT_COMMITMENT,
            ),
            ParameterType(
                name="ramp_limit_start_up",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="Ramp limit start-up",
                description=(
                    "Maximum active power increase at start up, per unit of the "
                    "nominal power. Only used if `committable=True`. Ignored if NaN."
                ),
                is_output_field=False,
                kind=AttributeKind.INPUT,
                unit="per unit",
                default="NaN",
                required=False,
                group=ParameterGroup.UNIT_COMMITMENT,
            ),
            ParameterType(
                name="ramp_limit_shut_down",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="Ramp limit shut-down",
                description=(
                    "Maximum active power decrease at shut down, per unit of the "
                    "nominal power. Only used if `committable=True`. Ignored if NaN."
                ),
                is_output_field=False,
                kind=AttributeKind.INPUT,
                unit="per unit",
                default="NaN",
                required=False,
                group=ParameterGroup.UNIT_COMMITMENT,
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
                series_support=SeriesSupport.REQUIRED,
                is_output_field=True,
                kind=AttributeKind.RESULT,
                default=1,
                required=False,
                group=ParameterGroup.UNIT_COMMITMENT,
            ),
            ParameterType(
                name="start_up",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="Start-up",
                description=(
                    "Whether the unit was started in the snapshot (1 is yes, 0 is "
                    "no). Only returned if `committable=True`."
                ),
                series_support=SeriesSupport.REQUIRED,
                is_output_field=True,
                kind=AttributeKind.RESULT,
                default=1.0,
                required=False,
                group=ParameterGroup.UNIT_COMMITMENT,
            ),
            ParameterType(
                name="shut_down",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="Shut-down",
                description=(
                    "Whether the unit was shut down in the snapshot (1 is yes, 0 is "
                    "no).  Only returned if `committable=True`."
                ),
                series_support=SeriesSupport.REQUIRED,
                is_output_field=True,
                kind=AttributeKind.RESULT,
                default=1.0,
                required=False,
                group=ParameterGroup.UNIT_COMMITMENT,
            ),
            ParameterType(
                name="maintainable",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.BOOL,
                display_name="Maintainable",
                description="Apply maintenance scheduling constraints.",
                is_output_field=False,
                kind=AttributeKind.INPUT,
                default=False,
                required=False,
                group=ParameterGroup.MAINTENANCE,
            ),
            ParameterType(
                name="maintenance_duration",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="Maintenance duration",
                description=(
                    "Elapsed time per maintenance event. Each event covers "
                    "consecutive snapshots whose weightings sum to at least this "
                    "value. Only if `maintainable=True`."
                ),
                is_output_field=False,
                kind=AttributeKind.INPUT,
                unit="hours",
                default=0,
                required=False,
                group=ParameterGroup.MAINTENANCE,
            ),
            ParameterType(
                name="maintenance_pu",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="Capacity unavailable during maintenance",
                description=(
                    "Fraction of capacity unavailable during maintenance (0-1). Only "
                    "if `maintainable=True`."
                ),
                is_output_field=False,
                kind=AttributeKind.INPUT,
                unit="per unit",
                default=1.0,
                required=False,
                group=ParameterGroup.MAINTENANCE,
            ),
            ParameterType(
                name="maintenance_events",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.INT,
                display_name="Maintenance events",
                description=(
                    "Number of required maintenance events per optimization horizon. "
                    "Only if `maintainable=True`."
                ),
                is_output_field=False,
                kind=AttributeKind.INPUT,
                default=1,
                required=False,
                group=ParameterGroup.MAINTENANCE,
            ),
            ParameterType(
                name="maintenance",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="Maintenance",
                description=(
                    "Maintenance status (1=in maintenance). Only returned if `maintainable=True`."
                ),
                series_support=SeriesSupport.REQUIRED,
                is_output_field=True,
                kind=AttributeKind.RESULT,
                default=0,
                required=False,
                group=ParameterGroup.MAINTENANCE,
            ),
            ParameterType(
                name="maintenance_start",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="Maintenance start",
                description=(
                    "Whether a maintenance event begins in the snapshot (1 is yes, 0 "
                    "is no). Only returned if `maintainable=True`."
                ),
                series_support=SeriesSupport.REQUIRED,
                is_output_field=True,
                kind=AttributeKind.RESULT,
                default=0,
                required=False,
                group=ParameterGroup.MAINTENANCE,
            ),
        ),
    ),
    ComponentType(
        name="GlobalConstraint",
        framework_name=FRAMEWORK_NAME,
        url_token="global_constraints",
        description="Constraints in the optimisation problem that apply to multiple components at once.",  # noqa: E501
        display=ComponentTypeDisplay(
            glyph=TypeGlyph.CONSTRAINT,
            rank=100,
            visibility=TypeVisibility.ALWAYS,
            section=ComponentTypeSection(slug=TypeSection.NETWORK, rank=50),
        ),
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
                is_output_field=False,
                kind=AttributeKind.INPUT,
                default="primary_energy",
                required=False,
                default_rank=1,
                group=ParameterGroup.CONSTRAINT,
            ),
            ParameterType(
                name="investment_period",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="Investment period",
                description=(
                    "Investment period for which the constraint is applied. If not "
                    "specified, the constraint is applied to all investment periods "
                    "together."
                ),
                is_output_field=False,
                kind=AttributeKind.INPUT,
                default="NaN",
                required=False,
                group=ParameterGroup.CONSTRAINT,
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
                is_output_field=False,
                kind=AttributeKind.INPUT,
                required=False,
                references=FieldReference(
                    kind=ReferenceKind.COMPONENT,
                    component_types=("Bus",),
                    strength=ReferenceStrength.ADVISORY,
                ),
                default_rank=5,
                group=ParameterGroup.CONSTRAINT,
            ),
            ParameterType(
                name="carrier_attribute",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.STRING,
                display_name="Carrier attribute",
                description=(
                    "If the global constraint is connected with a carrier, name the "
                    "associated carrier attribute. This must appear as a column in "
                    "`n.carriers`."
                ),
                is_output_field=False,
                kind=AttributeKind.INPUT,
                default="co2_emissions",
                required=False,
                references=FieldReference(kind=ReferenceKind.ATTRIBUTE, component_type="Carrier"),
                default_rank=2,
                group=ParameterGroup.CONSTRAINT,
            ),
            ParameterType(
                name="sense",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.STRING,
                display_name="Sense",
                description="Constraint sense; must be one of <=, == or >=",
                is_output_field=False,
                kind=AttributeKind.INPUT,
                default="==",
                required=False,
                default_rank=3,
                group=ParameterGroup.CONSTRAINT,
                allowed_values=(
                    SolveOptionChoice(value="<="),
                    SolveOptionChoice(value=">="),
                    SolveOptionChoice(value="=="),
                ),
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
                is_output_field=False,
                kind=AttributeKind.INPUT,
                default=0,
                required=False,
                default_rank=4,
                group=ParameterGroup.CONSTRAINT,
            ),
            ParameterType(
                name="mu",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="Shadow price",
                description="Shadow price of global constraint",
                is_output_field=True,
                kind=AttributeKind.RESULT,
                unit="currency/constant",
                default=0,
                required=False,
                default_rank=1,
                group=ParameterGroup.CONSTRAINT,
                paired_input="constant",
            ),
        ),
    ),
    ComponentType(
        name="Line",
        framework_name=FRAMEWORK_NAME,
        url_token="lines",
        description="Lines include distribution and transmission lines, overhead lines and cables.",  # noqa: E501
        display=ComponentTypeDisplay(
            glyph=TypeGlyph.LINE,
            rank=20,
            visibility=TypeVisibility.ALWAYS,
            section=ComponentTypeSection(slug=TypeSection.BRANCHES, rank=20),
        ),
        parameter_types=(
            ParameterType(
                name="bus0",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.STRING,
                display_name="From bus",
                description="Name of origin bus to which branch is attached.",
                is_output_field=False,
                kind=AttributeKind.INPUT,
                required=True,
                references=FieldReference(
                    kind=ReferenceKind.COMPONENT,
                    component_types=("Bus",),
                    strength=ReferenceStrength.REQUIRED,
                ),
                default_rank=1,
                group=ParameterGroup.BASICS,
            ),
            ParameterType(
                name="bus1",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.STRING,
                display_name="To bus",
                description="Name of destination bus to which branch is attached.",
                is_output_field=False,
                kind=AttributeKind.INPUT,
                required=True,
                references=FieldReference(
                    kind=ReferenceKind.COMPONENT,
                    component_types=("Bus",),
                    strength=ReferenceStrength.REQUIRED,
                ),
                default_rank=2,
                group=ParameterGroup.BASICS,
            ),
            ParameterType(
                name="active",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.BOOL,
                display_name="Active",
                description="Whether to consider the component in optimisation or not",
                is_output_field=False,
                kind=AttributeKind.INPUT,
                default=True,
                required=False,
                group=ParameterGroup.BASICS,
            ),
            ParameterType(
                name="length",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="Length",
                description=(
                    "Length of line used when `type` is set. Also useful for "
                    "calculating `capital_cost`."
                ),
                is_output_field=False,
                kind=AttributeKind.INPUT,
                unit="km",
                default=0,
                required=False,
                default_rank=4,
                group=ParameterGroup.BASICS,
            ),
            ParameterType(
                name="carrier",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.STRING,
                display_name="Carrier",
                description='Type of current. "AC" is the only valid value for lines.',
                is_output_field=False,
                kind=AttributeKind.INPUT,
                required=False,
                references=FieldReference(
                    kind=ReferenceKind.COMPONENT,
                    component_types=("Carrier",),
                    strength=ReferenceStrength.ADVISORY,
                ),
                group=ParameterGroup.BASICS,
            ),
            ParameterType(
                name="sub_network",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.STRING,
                display_name="Sub-network",
                description=(
                    "Name of sub-network to which lines belongs, as calculated by "
                    "`n.determine_network_topology()`. Do not set by hand."
                ),
                is_output_field=True,
                kind=AttributeKind.RESULT,
                required=False,
                group=ParameterGroup.BASICS,
            ),
            ParameterType(
                name="type",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.STRING,
                display_name="Line type",
                description=(
                    'Name of line standard type. If this is not an empty string "", '
                    "the line standard type impedance parameters are multiplied with "
                    "the `length` and divided/multiplied by `num_parallel` to compute "
                    "`x`, `r`, etc. This will override any values set in `r`, `x`, "
                    "and `b`. If the string is empty, values manually provided for "
                    "`r`, `x`, etc. are taken."
                ),
                is_output_field=False,
                kind=AttributeKind.INPUT,
                required=False,
                references=FieldReference(
                    kind=ReferenceKind.COMPONENT,
                    component_types=("LineType",),
                    strength=ReferenceStrength.REQUIRED,
                    also_catalogue=True,
                ),
                default_rank=3,
                group=ParameterGroup.ELECTRICAL,
            ),
            ParameterType(
                name="x",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="Series reactance",
                description=(
                    "Series reactance, must be non-zero for AC branch for linearised "
                    "power flow equations. If the line has series inductance $L$ in "
                    "Henries then $x = 2\\\\pi f L$ where $f$ is the frequency in "
                    "Hertz. Series impedance $z = r + jx$ must be non-zero for "
                    "non-linear power flow calculations. Ignored if `type` defined."
                ),
                is_output_field=False,
                kind=AttributeKind.INPUT,
                unit="Ohm",
                default=0,
                required=False,
                default_rank=5,
                group=ParameterGroup.ELECTRICAL,
            ),
            ParameterType(
                name="x_pu",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="X Pu",
                description=(
                    "Per unit series reactance calculated by "
                    "`n.calculate_dependent_values()` from `x` and `n.buses.v_nom`."
                ),
                is_output_field=True,
                kind=AttributeKind.RESULT,
                unit="per unit",
                default=0,
                required=False,
                group=ParameterGroup.ELECTRICAL,
                paired_input="x",
            ),
            ParameterType(
                name="x_pu_eff",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="X Pu Eff",
                description=(
                    "Effective per unit series reactance for linear power flow, "
                    "calculated by `n.calculate_dependent_values()` from `x` and "
                    "`n.buses.v_nom`"
                ),
                is_output_field=True,
                kind=AttributeKind.RESULT,
                unit="per unit",
                default=0,
                required=False,
                group=ParameterGroup.ELECTRICAL,
                paired_input="x",
            ),
            ParameterType(
                name="r",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="Series resistance",
                description=(
                    "Series resistance, must be non-zero for DC branch for linearised "
                    "power flow equations. Series impedance $z = r + jx$ must be "
                    "non-zero for the non-linear power flow. Ignored if `type` "
                    "defined."
                ),
                is_output_field=False,
                kind=AttributeKind.INPUT,
                unit="Ohm",
                default=0,
                required=False,
                default_rank=6,
                group=ParameterGroup.ELECTRICAL,
            ),
            ParameterType(
                name="r_pu",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="R Pu",
                description=(
                    "Per unit series resistance calculated by "
                    "`n.calculate_dependent_values()` from `r` and `n.buses.v_nom`."
                ),
                is_output_field=True,
                kind=AttributeKind.RESULT,
                unit="per unit",
                default=0,
                required=False,
                group=ParameterGroup.ELECTRICAL,
                paired_input="r",
            ),
            ParameterType(
                name="r_pu_eff",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="R Pu Eff",
                description=(
                    "Effective per unit series resistance for linear power flow, "
                    "calculated by `n.calculate_dependent_values()` from `r` and "
                    "`n.buses.v_nom`"
                ),
                is_output_field=True,
                kind=AttributeKind.RESULT,
                unit="per unit",
                default=0,
                required=False,
                group=ParameterGroup.ELECTRICAL,
                paired_input="r",
            ),
            ParameterType(
                name="g",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="Shunt conductance",
                description="Shunt conductivity. Shunt admittance is $y = g + jb$.",
                is_output_field=False,
                kind=AttributeKind.INPUT,
                unit="Siemens",
                default=0,
                required=False,
                group=ParameterGroup.ELECTRICAL,
            ),
            ParameterType(
                name="g_pu",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="G Pu",
                description=(
                    "Per unit shunt conductivity calculated by "
                    "`n.calculate_dependent_values()` from `g` and `n.buses.v_nom`."
                ),
                is_output_field=True,
                kind=AttributeKind.RESULT,
                unit="per unit",
                default=0,
                required=False,
                group=ParameterGroup.ELECTRICAL,
                paired_input="g",
            ),
            ParameterType(
                name="b",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="Shunt susceptance",
                description=(
                    "Shunt susceptance. If the line has shunt capacitance $C$ in "
                    "Farads then $b = 2\\\\pi f C$ where $f$ is the frequency in Hertz. "
                    "Shunt admittance is $y = g + jb$. Ignored if `type` defined."
                ),
                is_output_field=False,
                kind=AttributeKind.INPUT,
                unit="Siemens",
                default=0,
                required=False,
                group=ParameterGroup.ELECTRICAL,
            ),
            ParameterType(
                name="b_pu",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="B Pu",
                description=(
                    "Per unit shunt susceptance calculated by "
                    "`n.calculate_dependent_values()` from `b` and `n.buses.v_nom`."
                ),
                is_output_field=True,
                kind=AttributeKind.RESULT,
                unit="per unit",
                default=0,
                required=False,
                group=ParameterGroup.ELECTRICAL,
                paired_input="b",
            ),
            ParameterType(
                name="num_parallel",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="Parallel circuits",
                description=(
                    "When `type` is set, this is the number of parallel circuits. Can "
                    'also be fractional. If `type` is empty "" this value is ignored.'
                ),
                is_output_field=False,
                kind=AttributeKind.INPUT,
                default=1,
                required=False,
                group=ParameterGroup.ELECTRICAL,
            ),
            ParameterType(
                name="v_ang_min",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="Min voltage angle",
                description=(
                    "Deprecated and ignored. `v_ang_max` applies symmetrically as an "
                    "absolute voltage angle difference limit."
                ),
                is_output_field=False,
                kind=AttributeKind.INPUT,
                unit="degrees",
                default="-Infinity",
                required=False,
                group=ParameterGroup.ELECTRICAL,
            ),
            ParameterType(
                name="v_ang_max",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="Max voltage angle",
                description=(
                    "Maximum magnitude of the voltage angle difference across the "
                    "line in degrees. Enforced in the optimisation as a symmetric cap "
                    "on the line's angle difference. Ignored when inf."
                ),
                is_output_field=False,
                kind=AttributeKind.INPUT,
                unit="degrees",
                default="Infinity",
                required=False,
                group=ParameterGroup.ELECTRICAL,
            ),
            ParameterType(
                name="s_nom",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="Thermal rating",
                description=(
                    "Limit of apparent power which can pass through branch in either "
                    "direction. Ignored if `s_nom_extendable=True`."
                ),
                is_output_field=False,
                kind=AttributeKind.VARIABLE,
                unit="MVA",
                default=0,
                required=False,
                default_rank=7,
                group=ParameterGroup.CAPACITY,
            ),
            ParameterType(
                name="s_nom_opt",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="Optimised rating",
                description="Optimised nominal capacity for apparent power.",
                is_output_field=True,
                kind=AttributeKind.RESULT,
                unit="MVA",
                default=0,
                required=False,
                default_rank=3,
                group=ParameterGroup.CAPACITY,
                paired_input="s_nom",
            ),
            ParameterType(
                name="s_nom_mod",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="Module size",
                description=(
                    "Modular unit size of line expansion of `s_nom` (e.g. fixed "
                    "rating of added circuit). Introduces integer variables."
                ),
                is_output_field=False,
                kind=AttributeKind.INPUT,
                unit="MVA",
                default=0,
                required=False,
                group=ParameterGroup.CAPACITY,
            ),
            ParameterType(
                name="s_nom_extendable",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.BOOL,
                display_name="Extendable",
                description=("Switch to allow capacity `s_nom` to be extended in optimisation."),
                is_output_field=False,
                kind=AttributeKind.INPUT,
                default=False,
                required=False,
                default_rank=8,
                group=ParameterGroup.CAPACITY,
            ),
            ParameterType(
                name="s_nom_min",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="Min rating",
                description=("If `s_nom_extendable=True`, set the minimum value of `s_nom_opt`."),
                is_output_field=False,
                kind=AttributeKind.INPUT,
                unit="MVA",
                default=0,
                required=False,
                group=ParameterGroup.CAPACITY,
            ),
            ParameterType(
                name="s_nom_max",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="Max rating",
                description=("If `s_nom_extendable=True`, set the maximum value of `s_nom_opt`."),
                is_output_field=False,
                kind=AttributeKind.INPUT,
                unit="MVA",
                default="Infinity",
                required=False,
                default_rank=9,
                group=ParameterGroup.CAPACITY,
            ),
            ParameterType(
                name="s_nom_set",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="Fixed rating",
                description=(
                    "If `s_nom` is extendable in optimization, set the value of `s_nom_opt`."
                ),
                is_output_field=False,
                kind=AttributeKind.INPUT,
                unit="MVA",
                required=False,
                group=ParameterGroup.CAPACITY,
            ),
            ParameterType(
                name="build_year",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.INT,
                display_name="Build year",
                description="Build year of line.",
                is_output_field=False,
                kind=AttributeKind.INPUT,
                unit="year",
                default=0,
                required=False,
                group=ParameterGroup.CAPACITY,
            ),
            ParameterType(
                name="lifetime",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="Lifetime",
                description="Lifetime of line.",
                is_output_field=False,
                kind=AttributeKind.INPUT,
                unit="years",
                default="Infinity",
                required=False,
                group=ParameterGroup.CAPACITY,
            ),
            ParameterType(
                name="capital_cost",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="Capital cost",
                description=(
                    "Fixed period costs of extending `s_nom` by 1 MVA (e.g. "
                    "annuitized investment costs). Used directly unless "
                    "`overnight_cost` is specified. Any `length` factor must already "
                    "be included."
                ),
                is_output_field=False,
                kind=AttributeKind.INPUT,
                unit="currency/MVA",
                default=0,
                required=False,
                curve=CurveSupport(x="s_nom"),
                default_rank=10,
                group=ParameterGroup.COSTS,
            ),
            ParameterType(
                name="capital_cost_piecewise_opt",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="Capital Cost Piecewise Opt",
                description="Optimised capital cost when using piecewise linearisation.",
                is_output_field=True,
                kind=AttributeKind.RESULT,
                unit="currency/MVA",
                default=0.0,
                required=False,
                group=ParameterGroup.COSTS,
                paired_input="capital_cost",
            ),
            ParameterType(
                name="overnight_cost",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="Overnight cost",
                description=(
                    "Overnight (upfront) investment cost per MVA. If specified, PyPSA "
                    "calculates annuity using `discount_rate` and `lifetime`. Takes "
                    "precedence over `capital_cost`."
                ),
                is_output_field=False,
                kind=AttributeKind.INPUT,
                unit="currency/MVA",
                default="NaN",
                required=False,
                group=ParameterGroup.COSTS,
            ),
            ParameterType(
                name="discount_rate",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="Discount rate",
                description=(
                    "Discount rate for annuity calculation when using "
                    "`overnight_cost`. Supports 0% rate (simple depreciation)."
                ),
                is_output_field=False,
                kind=AttributeKind.INPUT,
                unit="per unit",
                default="NaN",
                required=False,
                group=ParameterGroup.COSTS,
            ),
            ParameterType(
                name="fom_cost",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="Fixed O&M cost",
                description=(
                    "Fixed period operation and maintenance cost per MVA, added to "
                    "annuitized investment cost."
                ),
                is_output_field=False,
                kind=AttributeKind.INPUT,
                unit="currency/MVA",
                default=0,
                required=False,
                group=ParameterGroup.COSTS,
            ),
            ParameterType(
                name="terrain_factor",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="Terrain factor",
                description=(
                    "Terrain factor for increasing `length` for `capital_cost` calculation."
                ),
                is_output_field=False,
                kind=AttributeKind.INPUT,
                unit="per unit",
                default=1,
                required=False,
                group=ParameterGroup.COSTS,
            ),
            ParameterType(
                name="s_max_pu",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="Max loading",
                description=(
                    "The maximum allowed absolute apparent power flow per unit of "
                    "`s_nom` for the optimisation (e.g. can set `s_max_pu<1` to "
                    "approximate $N-1$ contingency factor, or can be time-varying to "
                    "represent weather-dependent dynamic line rating for overhead "
                    "lines). A static scalar, or a per-timestep series with one value "
                    "per timestep."
                ),
                series_support=SeriesSupport.OPTIONAL,
                is_output_field=False,
                kind=AttributeKind.INPUT,
                unit="per unit",
                default=1,
                required=False,
                default_rank=11,
                group=ParameterGroup.OPERATION,
            ),
            ParameterType(
                name="mu_lower",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="Mu Lower",
                description=(
                    "Shadow price of lower `s_nom` limit $-F \\\\leq f$. Always "
                    "non-negative. On a network with stochastic scenarios, the shadow "
                    "price of each stochastic scenario is multiplied by the weight of "
                    "that stochastic scenario."
                ),
                series_support=SeriesSupport.REQUIRED,
                is_output_field=True,
                kind=AttributeKind.RESULT,
                unit="currency/MVA",
                default=0,
                required=False,
                group=ParameterGroup.OPERATION,
                paired_input="s_max_pu",
            ),
            ParameterType(
                name="mu_upper",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="Mu Upper",
                description=(
                    "Shadow price of upper `s_nom` limit $f \\\\leq F$. Always "
                    "non-negative. On a network with stochastic scenarios, the shadow "
                    "price of each stochastic scenario is multiplied by the weight of "
                    "that stochastic scenario."
                ),
                series_support=SeriesSupport.REQUIRED,
                is_output_field=True,
                kind=AttributeKind.RESULT,
                unit="currency/MVA",
                default=0,
                required=False,
                group=ParameterGroup.OPERATION,
                paired_input="s_max_pu",
            ),
            ParameterType(
                name="p0",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="Active power at bus 0",
                description=(
                    "Active power at `bus0` (positive if branch is withdrawing power from `bus0`)."
                ),
                series_support=SeriesSupport.REQUIRED,
                is_output_field=True,
                kind=AttributeKind.VARIABLE,
                unit="MW",
                default=0,
                required=False,
                default_rank=1,
                group=ParameterGroup.RESULTS,
            ),
            ParameterType(
                name="q0",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="Reactive power at bus 0",
                description=(
                    "Reactive power at `bus0` (positive if branch is withdrawing "
                    "power from `bus0`)."
                ),
                series_support=SeriesSupport.REQUIRED,
                is_output_field=True,
                kind=AttributeKind.RESULT,
                unit="MVar",
                default=0,
                required=False,
                group=ParameterGroup.RESULTS,
            ),
            ParameterType(
                name="p1",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="Active power at bus 1",
                description=(
                    "Active power at `bus1` (positive if branch is withdrawing power from `bus1`)."
                ),
                series_support=SeriesSupport.REQUIRED,
                is_output_field=True,
                kind=AttributeKind.VARIABLE,
                unit="MW",
                default=0,
                required=False,
                default_rank=2,
                group=ParameterGroup.RESULTS,
            ),
            ParameterType(
                name="q1",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="Reactive power at bus 1",
                description=(
                    "Reactive power at `bus1` (positive if branch is withdrawing "
                    "power from `bus1`)."
                ),
                series_support=SeriesSupport.REQUIRED,
                is_output_field=True,
                kind=AttributeKind.RESULT,
                unit="MVar",
                default=0,
                required=False,
                group=ParameterGroup.RESULTS,
            ),
        ),
    ),
    ComponentType(
        name="LineType",
        framework_name=FRAMEWORK_NAME,
        url_token="line_types",
        description="Standard line types with per length values for impedances.",  # noqa: E501
        display=ComponentTypeDisplay(
            glyph=TypeGlyph.STANDARD_TYPE,
            rank=140,
            visibility=TypeVisibility.ON_EXPAND,
            section=ComponentTypeSection(slug=TypeSection.BRANCHES, rank=20),
            parent="lines",
        ),
        parameter_types=(
            ParameterType(
                name="mounting",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.STRING,
                display_name="Mounting",
                description='Can be "ol" for overhead line or "cs" for cable',
                is_output_field=False,
                kind=AttributeKind.INPUT,
                default="ol",
                required=False,
                default_rank=6,
                group=ParameterGroup.BASICS,
            ),
            ParameterType(
                name="references",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.STRING,
                display_name="References",
                description="References for electrical parameters",
                is_output_field=False,
                kind=AttributeKind.INPUT,
                required=False,
                group=ParameterGroup.BASICS,
            ),
            ParameterType(
                name="f_nom",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="Nominal frequency",
                description="Nominal frequency",
                is_output_field=False,
                kind=AttributeKind.INPUT,
                unit="Hz",
                default=50.0,
                required=False,
                default_rank=1,
                group=ParameterGroup.ELECTRICAL,
            ),
            ParameterType(
                name="r_per_length",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="Resistance per length",
                description="Series resistance per length",
                is_output_field=False,
                kind=AttributeKind.INPUT,
                unit="Ohm per km",
                default=0.0,
                required=False,
                default_rank=2,
                group=ParameterGroup.ELECTRICAL,
            ),
            ParameterType(
                name="x_per_length",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="Reactance per length",
                description="Series reactance per length",
                is_output_field=False,
                kind=AttributeKind.INPUT,
                unit="Ohm per km",
                default=0.0,
                required=False,
                default_rank=3,
                group=ParameterGroup.ELECTRICAL,
            ),
            ParameterType(
                name="c_per_length",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="Capacitance per length",
                description="Shunt capacitance per length",
                is_output_field=False,
                kind=AttributeKind.INPUT,
                unit="nF per km",
                default=0.0,
                required=False,
                default_rank=4,
                group=ParameterGroup.ELECTRICAL,
            ),
            ParameterType(
                name="cross_section",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="Cross-section",
                description="Wire cross-section",
                is_output_field=False,
                kind=AttributeKind.INPUT,
                unit="mm2",
                default=0.0,
                required=False,
                default_rank=7,
                group=ParameterGroup.ELECTRICAL,
            ),
            ParameterType(
                name="i_nom",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="Nominal current",
                description="Nominal current",
                is_output_field=False,
                kind=AttributeKind.INPUT,
                unit="kA",
                default=0.0,
                required=False,
                default_rank=5,
                group=ParameterGroup.CAPACITY,
            ),
        ),
    ),
    ComponentType(
        name="Link",
        framework_name=FRAMEWORK_NAME,
        url_token="links",
        description="Links are used for controllable directed flows between two or more buses with arbitrary energy carriers (e.g. HVDC links, converters, conversions between carriers).",  # noqa: E501
        display=ComponentTypeDisplay(
            glyph=TypeGlyph.LINK,
            rank=30,
            visibility=TypeVisibility.ALWAYS,
            section=ComponentTypeSection(slug=TypeSection.BRANCHES, rank=20),
        ),
        port_families=(
            PortFamily(
                name="bus",
                base="bus1",
                input=True,
                pattern="^bus(?:[2-9]|[1-9]\\d+)(?![\\s\\S])",
                members="bus2, bus3, …",
                references=FieldReference(
                    kind=ReferenceKind.COMPONENT,
                    component_types=("Bus",),
                    strength=ReferenceStrength.REQUIRED,
                ),
            ),
            PortFamily(
                name="delay",
                base="delay",
                input=True,
                pattern="^delay(?:[2-9]|[1-9]\\d+)(?![\\s\\S])",
                members="delay2, delay3, …",
            ),
            PortFamily(
                name="cyclic_delay",
                base="cyclic_delay",
                input=True,
                pattern="^cyclic_delay(?:[2-9]|[1-9]\\d+)(?![\\s\\S])",
                members="cyclic_delay2, cyclic_delay3, …",
            ),
            PortFamily(
                name="efficiency",
                base="efficiency",
                input=True,
                pattern="^efficiency(?:[2-9]|[1-9]\\d+)(?![\\s\\S])",
                members="efficiency2, efficiency3, …",
            ),
            PortFamily(
                name="p",
                base="p1",
                input=False,
                pattern="^p(?:[2-9]|[1-9]\\d+)(?![\\s\\S])",
                members="p2, p3, …",
            ),
        ),
        parameter_types=(
            ParameterType(
                name="bus0",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.STRING,
                display_name="From bus",
                description="Name of origin bus to which link is attached.",
                is_output_field=False,
                kind=AttributeKind.INPUT,
                required=True,
                references=FieldReference(
                    kind=ReferenceKind.COMPONENT,
                    component_types=("Bus",),
                    strength=ReferenceStrength.REQUIRED,
                ),
                default_rank=1,
                group=ParameterGroup.BASICS,
            ),
            ParameterType(
                name="bus1",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.STRING,
                display_name="To bus",
                description=(
                    "Name of first destination bus to which link is attached. Further "
                    "destination buses (`bus2`, `bus3`, etc.) are automatically "
                    "expanded as needed."
                ),
                is_output_field=False,
                kind=AttributeKind.INPUT,
                required=True,
                references=FieldReference(
                    kind=ReferenceKind.COMPONENT,
                    component_types=("Bus",),
                    strength=ReferenceStrength.REQUIRED,
                ),
                default_rank=2,
                group=ParameterGroup.BASICS,
            ),
            ParameterType(
                name="type",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.STRING,
                display_name="Type",
                description="Placeholder for link type. Not implemented.",
                is_output_field=False,
                kind=AttributeKind.INPUT,
                required=False,
                group=ParameterGroup.BASICS,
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
                is_output_field=False,
                kind=AttributeKind.INPUT,
                required=False,
                references=FieldReference(
                    kind=ReferenceKind.COMPONENT,
                    component_types=("Carrier",),
                    strength=ReferenceStrength.ADVISORY,
                ),
                default_rank=3,
                group=ParameterGroup.BASICS,
            ),
            ParameterType(
                name="active",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.BOOL,
                display_name="Active",
                description=("Whether to consider the component in basic functionality or not"),
                is_output_field=False,
                kind=AttributeKind.INPUT,
                default=True,
                required=False,
                group=ParameterGroup.BASICS,
            ),
            ParameterType(
                name="length",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="Length",
                description=(
                    "Length of the link. Useful for calculating `capital_cost` for "
                    "HVDC connections."
                ),
                is_output_field=False,
                kind=AttributeKind.INPUT,
                unit="km",
                default=0,
                required=False,
                group=ParameterGroup.BASICS,
            ),
            ParameterType(
                name="build_year",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.INT,
                display_name="Build year",
                description="Build year",
                is_output_field=False,
                kind=AttributeKind.INPUT,
                unit="year",
                default=0,
                required=False,
                group=ParameterGroup.CAPACITY,
            ),
            ParameterType(
                name="lifetime",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="Lifetime",
                description="Lifetime",
                is_output_field=False,
                kind=AttributeKind.INPUT,
                unit="years",
                default="Infinity",
                required=False,
                group=ParameterGroup.CAPACITY,
            ),
            ParameterType(
                name="p_nom",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="Capacity",
                description=(
                    "Limit of power which can pass through link (in units of `bus0`). "
                    "Ignored if `p_nom_extendable=True`."
                ),
                is_output_field=False,
                kind=AttributeKind.VARIABLE,
                unit="MW",
                default=0,
                required=False,
                default_rank=5,
                group=ParameterGroup.CAPACITY,
            ),
            ParameterType(
                name="p_nom_opt",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="Optimised capacity",
                description="Optimised nominal capacity.",
                is_output_field=True,
                kind=AttributeKind.RESULT,
                unit="MW",
                default=0,
                required=False,
                default_rank=3,
                group=ParameterGroup.CAPACITY,
                paired_input="p_nom",
            ),
            ParameterType(
                name="p_nom_mod",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="Module size",
                description="Unit size of link module (e.g. fixed blocks of 100 MW).",
                is_output_field=False,
                kind=AttributeKind.INPUT,
                unit="MW",
                default=0,
                required=False,
                group=ParameterGroup.CAPACITY,
            ),
            ParameterType(
                name="p_nom_extendable",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.BOOL,
                display_name="Extendable",
                description="Switch to allow capacity `p_nom` to be extended.",
                is_output_field=False,
                kind=AttributeKind.INPUT,
                default=False,
                required=False,
                default_rank=6,
                group=ParameterGroup.CAPACITY,
            ),
            ParameterType(
                name="p_nom_min",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="Min capacity",
                description="If `p_nom_extendable=True`, set its minimum value.",
                is_output_field=False,
                kind=AttributeKind.INPUT,
                unit="MW",
                default=0,
                required=False,
                group=ParameterGroup.CAPACITY,
            ),
            ParameterType(
                name="p_nom_max",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="Max capacity",
                description="If `p_nom_extendable=True`, set its maximum value.",
                is_output_field=False,
                kind=AttributeKind.INPUT,
                unit="MW",
                default="Infinity",
                required=False,
                default_rank=7,
                group=ParameterGroup.CAPACITY,
            ),
            ParameterType(
                name="p_nom_set",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="Fixed capacity",
                description="If `p_nom` is extendable in optimization, set its value.",
                is_output_field=False,
                kind=AttributeKind.INPUT,
                unit="MW",
                required=False,
                group=ParameterGroup.CAPACITY,
            ),
            ParameterType(
                name="capital_cost",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="Capital cost",
                description=(
                    "Fixed period costs of extending `p_nom` by 1 MW (unit of `bus0`, "
                    "e.g. annuitized investment costs). Used directly unless "
                    "`overnight_cost` is specified. Any `length` factor must already "
                    "be included."
                ),
                is_output_field=False,
                kind=AttributeKind.INPUT,
                unit="currency/MW",
                default=0,
                required=False,
                curve=CurveSupport(x="p_nom"),
                default_rank=8,
                group=ParameterGroup.COSTS,
            ),
            ParameterType(
                name="capital_cost_piecewise_opt",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="Capital Cost Piecewise Opt",
                description="Optimised capital cost when using piecewise linearisation.",
                is_output_field=True,
                kind=AttributeKind.RESULT,
                unit="currency/MW",
                default=0.0,
                required=False,
                group=ParameterGroup.COSTS,
                paired_input="capital_cost",
            ),
            ParameterType(
                name="overnight_cost",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="Overnight cost",
                description=(
                    "Overnight (upfront) investment cost per MW (unit of `bus0`). If "
                    "specified, PyPSA calculates annuity using `discount_rate` and "
                    "`lifetime`. Takes precedence over `capital_cost`."
                ),
                is_output_field=False,
                kind=AttributeKind.INPUT,
                unit="currency/MW",
                default="NaN",
                required=False,
                group=ParameterGroup.COSTS,
            ),
            ParameterType(
                name="discount_rate",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="Discount rate",
                description=(
                    "Discount rate for annuity calculation when using "
                    "`overnight_cost`. Supports 0% rate (simple depreciation)."
                ),
                is_output_field=False,
                kind=AttributeKind.INPUT,
                unit="per unit",
                default="NaN",
                required=False,
                group=ParameterGroup.COSTS,
            ),
            ParameterType(
                name="fom_cost",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="Fixed O&M cost",
                description=(
                    "Fixed period operation and maintenance costs per MW (unit of "
                    "`bus0`), added to annuitized investment cost."
                ),
                is_output_field=False,
                kind=AttributeKind.INPUT,
                unit="currency/MW",
                default=0,
                required=False,
                group=ParameterGroup.COSTS,
            ),
            ParameterType(
                name="marginal_cost",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="Marginal cost",
                description=(
                    "Marginal cost of 1 MWh consumption from `bus0` (e.g. including "
                    "variable operation and maintenance costs of an electrolyser but "
                    "excluding electricity costs). A static scalar, or a per-timestep "
                    "series with one value per timestep."
                ),
                series_support=SeriesSupport.OPTIONAL,
                is_output_field=False,
                kind=AttributeKind.INPUT,
                unit="currency/MWh",
                default=0.0,
                required=False,
                curve=CurveSupport(x="p_pu", scaled_by="p_nom"),
                default_rank=9,
                group=ParameterGroup.COSTS,
            ),
            ParameterType(
                name="marginal_cost_piecewise_opt",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="Marginal Cost Piecewise Opt",
                description="Optimised marginal cost when using piecewise linearisation.",
                series_support=SeriesSupport.REQUIRED,
                is_output_field=True,
                kind=AttributeKind.RESULT,
                unit="currency/MWh",
                default=0.0,
                required=False,
                group=ParameterGroup.COSTS,
                paired_input="marginal_cost",
            ),
            ParameterType(
                name="marginal_cost_quadratic",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="Quadratic marginal cost",
                description=(
                    "Quadratic marginal cost for 1 MWh of consumption from `bus0`. A "
                    "static scalar, or a per-timestep series with one value per "
                    "timestep."
                ),
                series_support=SeriesSupport.OPTIONAL,
                is_output_field=False,
                kind=AttributeKind.INPUT,
                unit="currency/MW\u00b2h",
                default=0.0,
                required=False,
                group=ParameterGroup.COSTS,
            ),
            ParameterType(
                name="terrain_factor",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="Terrain factor",
                description=(
                    "Terrain factor for increasing `capital_cost` calculated from `length`."
                ),
                is_output_field=False,
                kind=AttributeKind.INPUT,
                unit="per unit",
                default=1,
                required=False,
                group=ParameterGroup.COSTS,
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
                    "(e.g. `efficiency2`, `efficiency3`, etc.). A static scalar, or a "
                    "per-timestep series with one value per timestep."
                ),
                series_support=SeriesSupport.OPTIONAL,
                is_output_field=False,
                kind=AttributeKind.INPUT,
                unit="per unit",
                default=1,
                required=False,
                curve=CurveSupport(x="p_pu", scaled_by="p_nom", one_sign=True),
                default_rank=4,
                group=ParameterGroup.OPERATION,
            ),
            ParameterType(
                name="p_set",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="Set output",
                description=(
                    "The dispatch set point for `p0` of the link (for optimisation "
                    "and power flow). A static scalar, or a per-timestep series with "
                    "one value per timestep."
                ),
                series_support=SeriesSupport.OPTIONAL,
                is_output_field=False,
                kind=AttributeKind.INPUT,
                unit="MW",
                required=False,
                group=ParameterGroup.OPERATION,
            ),
            ParameterType(
                name="p",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="Internal power",
                description="Internal power (positive if link is withdrawing from `bus0`).",
                series_support=SeriesSupport.REQUIRED,
                is_output_field=True,
                kind=AttributeKind.RESULT,
                unit="MW",
                default=0.0,
                required=False,
                group=ParameterGroup.OPERATION,
                paired_input="p_set",
            ),
            ParameterType(
                name="mu_p_set",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="Mu P Set",
                description=(
                    "Shadow price of fixed dispatch `p_set`. On a network with "
                    "stochastic scenarios, the shadow price of each stochastic "
                    "scenario is multiplied by the weight of that stochastic "
                    "scenario."
                ),
                series_support=SeriesSupport.REQUIRED,
                is_output_field=True,
                kind=AttributeKind.RESULT,
                unit="currency/MWh",
                required=False,
                group=ParameterGroup.OPERATION,
                paired_input="p_set",
            ),
            ParameterType(
                name="p_init",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="Initial output",
                description=(
                    "Active power used as a starting point for limiting the ramp in "
                    "the very first snapshot (for optimisation)"
                ),
                is_output_field=False,
                kind=AttributeKind.INPUT,
                unit="MW",
                required=False,
                group=ParameterGroup.OPERATION,
            ),
            ParameterType(
                name="p_min_pu",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="Min flow",
                description=(
                    "Minimal dispatch per unit of `p_nom` for the link. Can also be "
                    "negative. A static scalar, or a per-timestep series with one "
                    "value per timestep."
                ),
                series_support=SeriesSupport.OPTIONAL,
                is_output_field=False,
                kind=AttributeKind.INPUT,
                unit="per unit of p_nom",
                default=0.0,
                required=False,
                default_rank=10,
                group=ParameterGroup.OPERATION,
            ),
            ParameterType(
                name="mu_lower",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="Mu Lower",
                description=(
                    "Shadow price of lower `p_nom` limit  $-F \\\\leq f$. Always "
                    "non-negative. On a network with stochastic scenarios, the shadow "
                    "price of each stochastic scenario is multiplied by the weight of "
                    "that stochastic scenario."
                ),
                series_support=SeriesSupport.REQUIRED,
                is_output_field=True,
                kind=AttributeKind.RESULT,
                unit="currency/MW",
                required=False,
                group=ParameterGroup.OPERATION,
                paired_input="p_min_pu",
            ),
            ParameterType(
                name="p_max_pu",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="Max flow",
                description=(
                    "Maximal dispatch per unit of `p_nom` for the link. Can also be "
                    "negative. A static scalar, or a per-timestep series with one "
                    "value per timestep."
                ),
                series_support=SeriesSupport.OPTIONAL,
                is_output_field=False,
                kind=AttributeKind.INPUT,
                unit="per unit of p_nom",
                default=1.0,
                required=False,
                default_rank=11,
                group=ParameterGroup.OPERATION,
            ),
            ParameterType(
                name="mu_upper",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="Mu Upper",
                description=(
                    "Shadow price of upper `p_nom` limit $f \\\\leq F$. Always "
                    "non-negative. On a network with stochastic scenarios, the shadow "
                    "price of each stochastic scenario is multiplied by the weight of "
                    "that stochastic scenario."
                ),
                series_support=SeriesSupport.REQUIRED,
                is_output_field=True,
                kind=AttributeKind.RESULT,
                unit="currency/MW",
                required=False,
                group=ParameterGroup.OPERATION,
                paired_input="p_max_pu",
            ),
            ParameterType(
                name="ramp_limit_up",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="Ramp limit up",
                description=(
                    "Maximum increase from one snapshot to the next, per unit of "
                    "`p_nom`. Ignored if NaN. Does not consider snapshot weightings. "
                    "A static scalar, or a per-timestep series with one value per "
                    "timestep."
                ),
                series_support=SeriesSupport.OPTIONAL,
                is_output_field=False,
                kind=AttributeKind.INPUT,
                unit="per unit",
                default="NaN",
                required=False,
                group=ParameterGroup.OPERATION,
            ),
            ParameterType(
                name="mu_ramp_limit_up",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="Mu Ramp Limit Up",
                description=(
                    "Shadow price of upper ramp up limit. On a network with "
                    "stochastic scenarios, the shadow price of each stochastic "
                    "scenario is multiplied by the weight of that stochastic "
                    "scenario."
                ),
                series_support=SeriesSupport.REQUIRED,
                is_output_field=True,
                kind=AttributeKind.RESULT,
                unit="currency/MWh",
                required=False,
                group=ParameterGroup.OPERATION,
                paired_input="ramp_limit_up",
            ),
            ParameterType(
                name="ramp_limit_down",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="Ramp limit down",
                description=(
                    "Maximum decrease from one snapshot to the next, per unit of "
                    "`p_nom`. Ignored if NaN. Does not consider snapshot weightings. "
                    "A static scalar, or a per-timestep series with one value per "
                    "timestep."
                ),
                series_support=SeriesSupport.OPTIONAL,
                is_output_field=False,
                kind=AttributeKind.INPUT,
                unit="per unit",
                default="NaN",
                required=False,
                group=ParameterGroup.OPERATION,
            ),
            ParameterType(
                name="mu_ramp_limit_down",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="Mu Ramp Limit Down",
                description=(
                    "Shadow price of lower ramp down limit. On a network with "
                    "stochastic scenarios, the shadow price of each stochastic "
                    "scenario is multiplied by the weight of that stochastic "
                    "scenario."
                ),
                series_support=SeriesSupport.REQUIRED,
                is_output_field=True,
                kind=AttributeKind.RESULT,
                unit="currency/MWh",
                required=False,
                group=ParameterGroup.OPERATION,
                paired_input="ramp_limit_down",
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
                    "Auto-expanded as `delay2`, `delay3`, etc. for additional ports."
                ),
                is_output_field=False,
                kind=AttributeKind.INPUT,
                unit="snapshot weighting units",
                default=0,
                required=False,
                group=ParameterGroup.OPERATION,
            ),
            ParameterType(
                name="cyclic_delay",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.BOOL,
                display_name="Cyclic delay",
                description=(
                    "Whether delayed energy wraps cyclically from end to start of the "
                    "optimization period. If False, energy is lost at the tail and "
                    "first snapshots receive nothing from delayed links. "
                    "Auto-expanded as `cyclic_delay2`, `cyclic_delay3`, etc. for "
                    "additional ports."
                ),
                is_output_field=False,
                kind=AttributeKind.INPUT,
                default=True,
                required=False,
                group=ParameterGroup.OPERATION,
            ),
            ParameterType(
                name="stand_by_cost",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="Stand-by cost",
                description=(
                    "Stand-by cost for operating the link. This cost is incurred "
                    "whenever the status is 1 (including when dispatch decision is "
                    "zero). A static scalar, or a per-timestep series with one value "
                    "per timestep."
                ),
                series_support=SeriesSupport.OPTIONAL,
                is_output_field=False,
                kind=AttributeKind.INPUT,
                unit="currency/h",
                default=0.0,
                required=False,
                group=ParameterGroup.UNIT_COMMITMENT,
            ),
            ParameterType(
                name="committable",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.BOOL,
                display_name="Committable",
                description="Apply unit commitment constraints.",
                is_output_field=False,
                kind=AttributeKind.INPUT,
                default=False,
                required=False,
                group=ParameterGroup.UNIT_COMMITMENT,
            ),
            ParameterType(
                name="start_up_cost",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="Start-up cost",
                description=(
                    "Cost to start up the link. Only used if `committable=True`. A "
                    "static scalar, or a per-timestep series with one value per "
                    "timestep."
                ),
                series_support=SeriesSupport.OPTIONAL,
                is_output_field=False,
                kind=AttributeKind.INPUT,
                unit="currency",
                default=0,
                required=False,
                group=ParameterGroup.UNIT_COMMITMENT,
            ),
            ParameterType(
                name="shut_down_cost",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="Shut-down cost",
                description=(
                    "Cost to shut down the link. Only used if `committable=True`. A "
                    "static scalar, or a per-timestep series with one value per "
                    "timestep."
                ),
                series_support=SeriesSupport.OPTIONAL,
                is_output_field=False,
                kind=AttributeKind.INPUT,
                unit="currency",
                default=0,
                required=False,
                group=ParameterGroup.UNIT_COMMITMENT,
            ),
            ParameterType(
                name="min_up_time",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.INT,
                display_name="Min up time",
                description=(
                    "Minimum number of timesteps for status to be 1.  Only used if "
                    "`committable=True`. Does not consider snapshot weightings."
                ),
                is_output_field=False,
                kind=AttributeKind.INPUT,
                unit="timesteps",
                default=0,
                required=False,
                group=ParameterGroup.UNIT_COMMITMENT,
            ),
            ParameterType(
                name="min_down_time",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.INT,
                display_name="Min down time",
                description=(
                    "Minimum number of timesteps for status to be 0.  Only used if "
                    "`committable=True`. Does not consider snapshot weightings."
                ),
                is_output_field=False,
                kind=AttributeKind.INPUT,
                unit="timesteps",
                default=0,
                required=False,
                group=ParameterGroup.UNIT_COMMITMENT,
            ),
            ParameterType(
                name="up_time_before",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.INT,
                display_name="Up time before",
                description=(
                    "Number of timesteps that the link was online before the first "
                    "optimized timestep. Replaced by the solved status if earlier "
                    "timesteps were already optimized. Only used if "
                    "`committable=True`. Does not consider snapshot weightings."
                ),
                is_output_field=False,
                kind=AttributeKind.INPUT,
                unit="timesteps",
                default=1,
                required=False,
                group=ParameterGroup.UNIT_COMMITMENT,
            ),
            ParameterType(
                name="down_time_before",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.INT,
                display_name="Down time before",
                description=(
                    "Number of timesteps that the link was offline before the first "
                    "optimized timestep. Replaced by the solved status if earlier "
                    "timesteps were already optimized. Takes precedence over "
                    "`up_time_before` if positive. Only used if `committable=True`. "
                    "Does not consider snapshot weightings."
                ),
                is_output_field=False,
                kind=AttributeKind.INPUT,
                unit="timesteps",
                default=0,
                required=False,
                group=ParameterGroup.UNIT_COMMITMENT,
            ),
            ParameterType(
                name="ramp_limit_start_up",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="Ramp limit start-up",
                description=(
                    "Maximum increase at start up, per unit of `p_nom`. Only used if "
                    "`committable=True`. Ignored if NaN."
                ),
                is_output_field=False,
                kind=AttributeKind.INPUT,
                unit="per unit",
                default="NaN",
                required=False,
                group=ParameterGroup.UNIT_COMMITMENT,
            ),
            ParameterType(
                name="ramp_limit_shut_down",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="Ramp limit shut-down",
                description=(
                    "Maximum decrease at shut down, per unit of `p_nom`. Only used if "
                    "`committable=True`. Ignored if NaN."
                ),
                is_output_field=False,
                kind=AttributeKind.INPUT,
                unit="per unit",
                default="NaN",
                required=False,
                group=ParameterGroup.UNIT_COMMITMENT,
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
                series_support=SeriesSupport.REQUIRED,
                is_output_field=True,
                kind=AttributeKind.RESULT,
                default=1.0,
                required=False,
                group=ParameterGroup.UNIT_COMMITMENT,
            ),
            ParameterType(
                name="start_up",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="Start-up",
                description=(
                    "Whether the unit was started in the snapshot (1 is yes, 0 is "
                    "no). Only returned if `committable=True`."
                ),
                series_support=SeriesSupport.REQUIRED,
                is_output_field=True,
                kind=AttributeKind.RESULT,
                default=1.0,
                required=False,
                group=ParameterGroup.UNIT_COMMITMENT,
            ),
            ParameterType(
                name="shut_down",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="Shut-down",
                description=(
                    "Whether the unit was shut down in the snapshot (1 is yes, 0 is "
                    "no).  Only returned if `committable=True`."
                ),
                series_support=SeriesSupport.REQUIRED,
                is_output_field=True,
                kind=AttributeKind.RESULT,
                default=1.0,
                required=False,
                group=ParameterGroup.UNIT_COMMITMENT,
            ),
            ParameterType(
                name="maintainable",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.BOOL,
                display_name="Maintainable",
                description="Apply maintenance scheduling constraints.",
                is_output_field=False,
                kind=AttributeKind.INPUT,
                default=False,
                required=False,
                group=ParameterGroup.MAINTENANCE,
            ),
            ParameterType(
                name="maintenance_duration",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="Maintenance duration",
                description=(
                    "Elapsed time per maintenance event. Each event covers "
                    "consecutive snapshots whose weightings sum to at least this "
                    "value. Only if `maintainable=True`."
                ),
                is_output_field=False,
                kind=AttributeKind.INPUT,
                unit="hours",
                default=0,
                required=False,
                group=ParameterGroup.MAINTENANCE,
            ),
            ParameterType(
                name="maintenance_pu",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="Capacity unavailable during maintenance",
                description=(
                    "Fraction of capacity unavailable during maintenance (0-1). Only "
                    "if `maintainable=True`."
                ),
                is_output_field=False,
                kind=AttributeKind.INPUT,
                unit="per unit",
                default=1.0,
                required=False,
                group=ParameterGroup.MAINTENANCE,
            ),
            ParameterType(
                name="maintenance_events",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.INT,
                display_name="Maintenance events",
                description=(
                    "Number of required maintenance events per optimization horizon. "
                    "Only if `maintainable=True`."
                ),
                is_output_field=False,
                kind=AttributeKind.INPUT,
                default=1,
                required=False,
                group=ParameterGroup.MAINTENANCE,
            ),
            ParameterType(
                name="maintenance",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="Maintenance",
                description=(
                    "Maintenance status (1=in maintenance). Only returned if `maintainable=True`."
                ),
                series_support=SeriesSupport.REQUIRED,
                is_output_field=True,
                kind=AttributeKind.RESULT,
                default=0,
                required=False,
                group=ParameterGroup.MAINTENANCE,
            ),
            ParameterType(
                name="maintenance_start",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="Maintenance start",
                description=(
                    "Whether a maintenance event begins in the snapshot (1 is yes, 0 "
                    "is no). Only returned if `maintainable=True`."
                ),
                series_support=SeriesSupport.REQUIRED,
                is_output_field=True,
                kind=AttributeKind.RESULT,
                default=0,
                required=False,
                group=ParameterGroup.MAINTENANCE,
            ),
            ParameterType(
                name="p0",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="Active power at bus 0",
                description=("Power at `bus0` (positive if link is withdrawing from `bus0`)."),
                series_support=SeriesSupport.REQUIRED,
                is_output_field=True,
                kind=AttributeKind.VARIABLE,
                unit="MW",
                default=0.0,
                required=False,
                default_rank=1,
                group=ParameterGroup.RESULTS,
            ),
            ParameterType(
                name="p1",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="Active power at bus 1",
                description=("Power at `bus1` (positive if link is withdrawing from `bus1`)."),
                series_support=SeriesSupport.REQUIRED,
                is_output_field=True,
                kind=AttributeKind.VARIABLE,
                unit="MW",
                default=0.0,
                required=False,
                default_rank=2,
                group=ParameterGroup.RESULTS,
            ),
        ),
    ),
    ComponentType(
        name="Load",
        framework_name=FRAMEWORK_NAME,
        url_token="loads",
        description="Loads represent a demand at the bus they are connected to (e.g. PQ power consumer).",  # noqa: E501
        display=ComponentTypeDisplay(
            glyph=TypeGlyph.LOAD,
            rank=60,
            visibility=TypeVisibility.ALWAYS,
            section=ComponentTypeSection(slug=TypeSection.SUPPLY_AND_DEMAND, rank=30),
        ),
        parameter_types=(
            ParameterType(
                name="bus",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.STRING,
                display_name="Bus",
                description="Name of bus to which load is attached.",
                is_output_field=False,
                kind=AttributeKind.INPUT,
                required=True,
                references=FieldReference(
                    kind=ReferenceKind.COMPONENT,
                    component_types=("Bus",),
                    strength=ReferenceStrength.REQUIRED,
                ),
                default_rank=1,
                group=ParameterGroup.BASICS,
            ),
            ParameterType(
                name="carrier",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.STRING,
                display_name="Carrier",
                description="Carrier of the load.",
                is_output_field=False,
                kind=AttributeKind.INPUT,
                required=False,
                references=FieldReference(
                    kind=ReferenceKind.COMPONENT,
                    component_types=("Carrier",),
                    strength=ReferenceStrength.ADVISORY,
                ),
                default_rank=2,
                group=ParameterGroup.BASICS,
            ),
            ParameterType(
                name="type",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.STRING,
                display_name="Type",
                description="Placeholder for load type. Not implemented.",
                is_output_field=False,
                kind=AttributeKind.INPUT,
                required=False,
                group=ParameterGroup.BASICS,
            ),
            ParameterType(
                name="sign",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="Sign",
                description="Sign (opposite sign to generator)",
                is_output_field=False,
                kind=AttributeKind.INPUT,
                default=-1,
                required=False,
                group=ParameterGroup.BASICS,
            ),
            ParameterType(
                name="active",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.BOOL,
                display_name="Active",
                description="Whether to consider the component in optimisation or not.",
                is_output_field=False,
                kind=AttributeKind.INPUT,
                default=True,
                required=False,
                group=ParameterGroup.BASICS,
            ),
            ParameterType(
                name="q_set",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="Reactive demand",
                description=(
                    "Reactive power consumption (positive if the load is inductive). "
                    "A static scalar, or a per-timestep series with one value per "
                    "timestep."
                ),
                series_support=SeriesSupport.OPTIONAL,
                is_output_field=False,
                kind=AttributeKind.INPUT,
                unit="MVar",
                default=0,
                required=False,
                group=ParameterGroup.ELECTRICAL,
            ),
            ParameterType(
                name="q",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="Reactive power",
                description="Reactive power (positive if net load)",
                series_support=SeriesSupport.REQUIRED,
                is_output_field=True,
                kind=AttributeKind.RESULT,
                unit="MVar",
                default=0,
                required=False,
                group=ParameterGroup.ELECTRICAL,
                paired_input="q_set",
            ),
            ParameterType(
                name="p_set",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="Demand",
                description=(
                    "Active power consumption (positive if the load is consuming "
                    "power). A static scalar, or a per-timestep series with one value "
                    "per timestep."
                ),
                series_support=SeriesSupport.OPTIONAL,
                is_output_field=False,
                kind=AttributeKind.INPUT,
                unit="MW",
                default=0,
                required=False,
                default_rank=3,
                group=ParameterGroup.OPERATION,
            ),
            ParameterType(
                name="p",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="Active power",
                description="Active power at bus (positive if net load)",
                series_support=SeriesSupport.REQUIRED,
                is_output_field=True,
                kind=AttributeKind.RESULT,
                unit="MW",
                default=0,
                required=False,
                default_rank=1,
                group=ParameterGroup.OPERATION,
                paired_input="p_set",
            ),
        ),
    ),
    ComponentType(
        name="Process",
        framework_name=FRAMEWORK_NAME,
        url_token="processes",
        description="Processes are used for controllable conversion processes involving two or more buses with arbitrary energy carriers (e.g. conversions between carriers).",  # noqa: E501
        display=ComponentTypeDisplay(
            glyph=TypeGlyph.PROCESS,
            rank=35,
            visibility=TypeVisibility.ON_EXPAND,
            section=ComponentTypeSection(slug=TypeSection.BRANCHES, rank=20),
        ),
        port_families=(
            PortFamily(
                name="bus",
                base="bus1",
                input=True,
                pattern="^bus(?:[2-9]|[1-9]\\d+)(?![\\s\\S])",
                members="bus2, bus3, …",
                references=FieldReference(
                    kind=ReferenceKind.COMPONENT,
                    component_types=("Bus",),
                    strength=ReferenceStrength.REQUIRED,
                ),
            ),
            PortFamily(
                name="delay",
                base="delay1",
                input=True,
                pattern="^delay(?:[2-9]|[1-9]\\d+)(?![\\s\\S])",
                members="delay2, delay3, …",
            ),
            PortFamily(
                name="cyclic_delay",
                base="cyclic_delay1",
                input=True,
                pattern="^cyclic_delay(?:[2-9]|[1-9]\\d+)(?![\\s\\S])",
                members="cyclic_delay2, cyclic_delay3, …",
            ),
            PortFamily(
                name="rate",
                base="rate1",
                input=True,
                pattern="^rate(?:[2-9]|[1-9]\\d+)(?![\\s\\S])",
                members="rate2, rate3, …",
            ),
            PortFamily(
                name="p",
                base="p1",
                input=False,
                pattern="^p(?:[2-9]|[1-9]\\d+)(?![\\s\\S])",
                members="p2, p3, …",
            ),
        ),
        parameter_types=(
            ParameterType(
                name="bus0",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.STRING,
                display_name="Bus 0",
                description="Name of first bus to which process is attached.",
                is_output_field=False,
                kind=AttributeKind.INPUT,
                required=True,
                references=FieldReference(
                    kind=ReferenceKind.COMPONENT,
                    component_types=("Bus",),
                    strength=ReferenceStrength.REQUIRED,
                ),
                default_rank=1,
                group=ParameterGroup.BASICS,
            ),
            ParameterType(
                name="bus1",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.STRING,
                display_name="Bus 1",
                description=(
                    "Name of second bus to which process is attached. Further buses "
                    "(`bus2`, `bus3`, etc.) are automatically expanded as needed."
                ),
                is_output_field=False,
                kind=AttributeKind.INPUT,
                required=True,
                references=FieldReference(
                    kind=ReferenceKind.COMPONENT,
                    component_types=("Bus",),
                    strength=ReferenceStrength.REQUIRED,
                ),
                default_rank=2,
                group=ParameterGroup.BASICS,
            ),
            ParameterType(
                name="type",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.STRING,
                display_name="Type",
                description="Placeholder for process type. Not implemented.",
                is_output_field=False,
                kind=AttributeKind.INPUT,
                required=False,
                group=ParameterGroup.BASICS,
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
                is_output_field=False,
                kind=AttributeKind.INPUT,
                required=False,
                references=FieldReference(
                    kind=ReferenceKind.COMPONENT,
                    component_types=("Carrier",),
                    strength=ReferenceStrength.ADVISORY,
                ),
                default_rank=3,
                group=ParameterGroup.BASICS,
            ),
            ParameterType(
                name="active",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.BOOL,
                display_name="Active",
                description=("Whether to consider the component in basic functionality or not"),
                is_output_field=False,
                kind=AttributeKind.INPUT,
                default=True,
                required=False,
                group=ParameterGroup.BASICS,
            ),
            ParameterType(
                name="length",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="Length",
                description=(
                    "Length of the process. Useful for calculating `capital_cost` for "
                    "HVDC connections."
                ),
                is_output_field=False,
                kind=AttributeKind.INPUT,
                unit="km",
                default=0,
                required=False,
                group=ParameterGroup.BASICS,
            ),
            ParameterType(
                name="build_year",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.INT,
                display_name="Build year",
                description="Build year",
                is_output_field=False,
                kind=AttributeKind.INPUT,
                unit="year",
                default=0,
                required=False,
                group=ParameterGroup.CAPACITY,
            ),
            ParameterType(
                name="lifetime",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="Lifetime",
                description="Lifetime",
                is_output_field=False,
                kind=AttributeKind.INPUT,
                unit="years",
                default="Infinity",
                required=False,
                group=ParameterGroup.CAPACITY,
            ),
            ParameterType(
                name="p_nom",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="Capacity",
                description=(
                    "Limit of internal power `p` which can pass through process (in "
                    "units of `p`, which equals the flow at any bus whose `rate` is "
                    "set to \u00b11; with the default `rate0=-1` this is the flow at "
                    "`bus0`). Ignored if `p_nom_extendable=True`."
                ),
                is_output_field=False,
                kind=AttributeKind.VARIABLE,
                unit="MW",
                default=0,
                required=False,
                default_rank=6,
                group=ParameterGroup.CAPACITY,
            ),
            ParameterType(
                name="p_nom_opt",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="Optimised capacity",
                description="Optimised nominal capacity.",
                is_output_field=True,
                kind=AttributeKind.RESULT,
                unit="MW",
                default=0,
                required=False,
                default_rank=3,
                group=ParameterGroup.CAPACITY,
                paired_input="p_nom",
            ),
            ParameterType(
                name="p_nom_mod",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="Module size",
                description="Unit size of process module (e.g. fixed blocks of 100 MW).",
                is_output_field=False,
                kind=AttributeKind.INPUT,
                unit="MW",
                default=0,
                required=False,
                group=ParameterGroup.CAPACITY,
            ),
            ParameterType(
                name="p_nom_extendable",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.BOOL,
                display_name="Extendable",
                description="Switch to allow capacity `p_nom` to be extended.",
                is_output_field=False,
                kind=AttributeKind.INPUT,
                default=False,
                required=False,
                default_rank=7,
                group=ParameterGroup.CAPACITY,
            ),
            ParameterType(
                name="p_nom_min",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="Min capacity",
                description="If `p_nom_extendable=True`, set its minimum value.",
                is_output_field=False,
                kind=AttributeKind.INPUT,
                unit="MW",
                default=0,
                required=False,
                group=ParameterGroup.CAPACITY,
            ),
            ParameterType(
                name="p_nom_max",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="Max capacity",
                description="If `p_nom_extendable=True`, set its maximum value.",
                is_output_field=False,
                kind=AttributeKind.INPUT,
                unit="MW",
                default="Infinity",
                required=False,
                group=ParameterGroup.CAPACITY,
            ),
            ParameterType(
                name="p_nom_set",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="Fixed capacity",
                description="If `p_nom` is extendable in optimization, set its value.",
                is_output_field=False,
                kind=AttributeKind.INPUT,
                unit="MW",
                required=False,
                group=ParameterGroup.CAPACITY,
            ),
            ParameterType(
                name="capital_cost",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="Capital cost",
                description=(
                    "Fixed period costs of extending `p_nom` by 1 MW (unit of "
                    "internal power `p`, e.g. annuitized investment costs). Used "
                    "directly unless `overnight_cost` is specified. Any `length` "
                    "factor must already be included."
                ),
                is_output_field=False,
                kind=AttributeKind.INPUT,
                unit="currency/MW",
                default=0,
                required=False,
                curve=CurveSupport(x="p_nom"),
                default_rank=8,
                group=ParameterGroup.COSTS,
            ),
            ParameterType(
                name="capital_cost_piecewise_opt",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="Capital Cost Piecewise Opt",
                description="Optimised capital cost when using piecewise linearisation.",
                is_output_field=True,
                kind=AttributeKind.RESULT,
                unit="currency/MW",
                default=0.0,
                required=False,
                group=ParameterGroup.COSTS,
                paired_input="capital_cost",
            ),
            ParameterType(
                name="overnight_cost",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="Overnight cost",
                description=(
                    "Overnight (upfront) investment cost per MW (unit of internal "
                    "power `p`). If specified, PyPSA calculates annuity using "
                    "`discount_rate` and `lifetime`. Takes precedence over "
                    "`capital_cost`."
                ),
                is_output_field=False,
                kind=AttributeKind.INPUT,
                unit="currency/MW",
                default="NaN",
                required=False,
                group=ParameterGroup.COSTS,
            ),
            ParameterType(
                name="discount_rate",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="Discount rate",
                description=(
                    "Discount rate for annuity calculation when using "
                    "`overnight_cost`. Supports 0% rate (simple depreciation)."
                ),
                is_output_field=False,
                kind=AttributeKind.INPUT,
                unit="per unit",
                default="NaN",
                required=False,
                group=ParameterGroup.COSTS,
            ),
            ParameterType(
                name="fom_cost",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="Fixed O&M cost",
                description=(
                    "Fixed period operation and maintenance costs per MW (unit of "
                    "internal power `p`), added to annuitized investment cost."
                ),
                is_output_field=False,
                kind=AttributeKind.INPUT,
                unit="currency/MW",
                default=0,
                required=False,
                group=ParameterGroup.COSTS,
            ),
            ParameterType(
                name="marginal_cost",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="Marginal cost",
                description=(
                    "Marginal cost of 1 MWh of internal power `p` (e.g. including "
                    "variable operation and maintenance costs of an electrolyser but "
                    "excluding electricity costs). Equals the cost per MWh at `bus0` "
                    "when `rate0=-1`. A static scalar, or a per-timestep series with "
                    "one value per timestep."
                ),
                series_support=SeriesSupport.OPTIONAL,
                is_output_field=False,
                kind=AttributeKind.INPUT,
                unit="currency/MWh",
                default=0.0,
                required=False,
                curve=CurveSupport(x="p_pu", scaled_by="p_nom"),
                default_rank=9,
                group=ParameterGroup.COSTS,
            ),
            ParameterType(
                name="marginal_cost_piecewise_opt",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="Marginal Cost Piecewise Opt",
                description="Optimised marginal cost when using piecewise linearisation.",
                series_support=SeriesSupport.REQUIRED,
                is_output_field=True,
                kind=AttributeKind.RESULT,
                unit="currency/MWh",
                default=0.0,
                required=False,
                group=ParameterGroup.COSTS,
                paired_input="marginal_cost",
            ),
            ParameterType(
                name="marginal_cost_quadratic",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="Quadratic marginal cost",
                description=(
                    "Quadratic marginal cost for 1 MWh of internal power `p`. A "
                    "static scalar, or a per-timestep series with one value per "
                    "timestep."
                ),
                series_support=SeriesSupport.OPTIONAL,
                is_output_field=False,
                kind=AttributeKind.INPUT,
                unit="currency/MW\u00b2h",
                default=0.0,
                required=False,
                group=ParameterGroup.COSTS,
            ),
            ParameterType(
                name="terrain_factor",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="Terrain factor",
                description=(
                    "Terrain factor for increasing `capital_cost` calculated from `length`."
                ),
                is_output_field=False,
                kind=AttributeKind.INPUT,
                unit="per unit",
                default=1,
                required=False,
                group=ParameterGroup.COSTS,
            ),
            ParameterType(
                name="rate0",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="Transfer rate at bus 0",
                description=(
                    "Rate of energy transfer at `bus0` relative to internal power "
                    "`p`. Can be time-dependent (e.g. to represent "
                    "temperature-dependent heat pump COP).  `Rate`s for further buses "
                    "(e.g. `bus2`, `bus3`, etc.) are automatically expanded as needed "
                    "(e.g. `rate2`, `rate3`, etc.). A static scalar, or a "
                    "per-timestep series with one value per timestep."
                ),
                series_support=SeriesSupport.OPTIONAL,
                is_output_field=False,
                kind=AttributeKind.INPUT,
                unit="per unit",
                default=-1,
                required=False,
                curve=CurveSupport(x="p_pu", scaled_by="p_nom", one_sign=True),
                default_rank=4,
                group=ParameterGroup.OPERATION,
            ),
            ParameterType(
                name="rate1",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="Transfer rate at bus 1",
                description=(
                    "Rate of energy transfer at `bus1` relative to internal power "
                    "`p`. Can be time-dependent (e.g. to represent "
                    "temperature-dependent heat pump COP).  `Rate`s for further buses "
                    "(e.g. `bus2`, `bus3`, etc.) are automatically expanded as needed "
                    "(e.g. `rate2`, `rate3`, etc.). A static scalar, or a "
                    "per-timestep series with one value per timestep."
                ),
                series_support=SeriesSupport.OPTIONAL,
                is_output_field=False,
                kind=AttributeKind.INPUT,
                unit="per unit",
                default=1,
                required=False,
                curve=CurveSupport(x="p_pu", scaled_by="p_nom", one_sign=True),
                default_rank=5,
                group=ParameterGroup.OPERATION,
            ),
            ParameterType(
                name="p_set",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="Set output",
                description=(
                    "The dispatch set point for `p0` of the process (for optimisation "
                    "and power flow). A static scalar, or a per-timestep series with "
                    "one value per timestep."
                ),
                series_support=SeriesSupport.OPTIONAL,
                is_output_field=False,
                kind=AttributeKind.INPUT,
                unit="MW",
                required=False,
                group=ParameterGroup.OPERATION,
            ),
            ParameterType(
                name="p",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="Internal power",
                description="Power in component.",
                series_support=SeriesSupport.REQUIRED,
                is_output_field=True,
                kind=AttributeKind.RESULT,
                unit="MW",
                default=0.0,
                required=False,
                group=ParameterGroup.OPERATION,
                paired_input="p_set",
            ),
            ParameterType(
                name="mu_p_set",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="Mu P Set",
                description=(
                    "Shadow price of fixed dispatch `p_set`. On a network with "
                    "stochastic scenarios, the shadow price of each stochastic "
                    "scenario is multiplied by the weight of that stochastic "
                    "scenario."
                ),
                series_support=SeriesSupport.REQUIRED,
                is_output_field=True,
                kind=AttributeKind.RESULT,
                unit="currency/MWh",
                required=False,
                group=ParameterGroup.OPERATION,
                paired_input="p_set",
            ),
            ParameterType(
                name="p_init",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="Initial output",
                description=(
                    "Active power used as a starting point for limiting the ramp in "
                    "the very first snapshot (for optimisation)"
                ),
                is_output_field=False,
                kind=AttributeKind.INPUT,
                unit="MW",
                required=False,
                group=ParameterGroup.OPERATION,
            ),
            ParameterType(
                name="p_min_pu",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="Min flow",
                description=(
                    "Minimal dispatch per unit of `p_nom` for the process. Can also "
                    "be negative. A static scalar, or a per-timestep series with one "
                    "value per timestep."
                ),
                series_support=SeriesSupport.OPTIONAL,
                is_output_field=False,
                kind=AttributeKind.INPUT,
                unit="per unit of p_nom",
                default=0.0,
                required=False,
                group=ParameterGroup.OPERATION,
            ),
            ParameterType(
                name="mu_lower",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="Mu Lower",
                description=(
                    "Shadow price of lower `p_nom` limit  $-F \\\\leq f$. Always "
                    "non-negative. On a network with stochastic scenarios, the shadow "
                    "price of each stochastic scenario is multiplied by the weight of "
                    "that stochastic scenario."
                ),
                series_support=SeriesSupport.REQUIRED,
                is_output_field=True,
                kind=AttributeKind.RESULT,
                unit="currency/MW",
                required=False,
                group=ParameterGroup.OPERATION,
                paired_input="p_min_pu",
            ),
            ParameterType(
                name="p_max_pu",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="Max flow",
                description=(
                    "Maximal dispatch per unit of `p_nom` for the process. Can also "
                    "be negative. A static scalar, or a per-timestep series with one "
                    "value per timestep."
                ),
                series_support=SeriesSupport.OPTIONAL,
                is_output_field=False,
                kind=AttributeKind.INPUT,
                unit="per unit of p_nom",
                default=1.0,
                required=False,
                default_rank=10,
                group=ParameterGroup.OPERATION,
            ),
            ParameterType(
                name="mu_upper",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="Mu Upper",
                description=(
                    "Shadow price of upper `p_nom` limit $f \\\\leq F$. Always "
                    "non-negative. On a network with stochastic scenarios, the shadow "
                    "price of each stochastic scenario is multiplied by the weight of "
                    "that stochastic scenario."
                ),
                series_support=SeriesSupport.REQUIRED,
                is_output_field=True,
                kind=AttributeKind.RESULT,
                unit="currency/MW",
                required=False,
                group=ParameterGroup.OPERATION,
                paired_input="p_max_pu",
            ),
            ParameterType(
                name="ramp_limit_up",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="Ramp limit up",
                description=(
                    "Maximum increase from one snapshot to the next, per unit of "
                    "`p_nom`. Ignored if NaN. Does not consider snapshot weightings. "
                    "A static scalar, or a per-timestep series with one value per "
                    "timestep."
                ),
                series_support=SeriesSupport.OPTIONAL,
                is_output_field=False,
                kind=AttributeKind.INPUT,
                unit="per unit",
                default="NaN",
                required=False,
                group=ParameterGroup.OPERATION,
            ),
            ParameterType(
                name="mu_ramp_limit_up",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="Mu Ramp Limit Up",
                description=(
                    "Shadow price of upper ramp up limit. On a network with "
                    "stochastic scenarios, the shadow price of each stochastic "
                    "scenario is multiplied by the weight of that stochastic "
                    "scenario."
                ),
                series_support=SeriesSupport.REQUIRED,
                is_output_field=True,
                kind=AttributeKind.RESULT,
                unit="currency/MWh",
                required=False,
                group=ParameterGroup.OPERATION,
                paired_input="ramp_limit_up",
            ),
            ParameterType(
                name="ramp_limit_down",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="Ramp limit down",
                description=(
                    "Maximum decrease from one snapshot to the next, per unit of "
                    "`p_nom`. Ignored if NaN. Does not consider snapshot weightings. "
                    "A static scalar, or a per-timestep series with one value per "
                    "timestep."
                ),
                series_support=SeriesSupport.OPTIONAL,
                is_output_field=False,
                kind=AttributeKind.INPUT,
                unit="per unit",
                default="NaN",
                required=False,
                group=ParameterGroup.OPERATION,
            ),
            ParameterType(
                name="mu_ramp_limit_down",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="Mu Ramp Limit Down",
                description=(
                    "Shadow price of lower ramp down limit. On a network with "
                    "stochastic scenarios, the shadow price of each stochastic "
                    "scenario is multiplied by the weight of that stochastic "
                    "scenario."
                ),
                series_support=SeriesSupport.REQUIRED,
                is_output_field=True,
                kind=AttributeKind.RESULT,
                unit="currency/MWh",
                required=False,
                group=ParameterGroup.OPERATION,
                paired_input="ramp_limit_down",
            ),
            ParameterType(
                name="delay0",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.INT,
                display_name="Delay at bus 0",
                description=(
                    "Delay of energy delivery to `bus0` in units of "
                    "`n.snapshot_weightings.generators`. Energy withdrawn at snapshot "
                    "`t` arrives at the first snapshot whose cumulative generator "
                    "weighting start is at least `delay0` units later. Auto-expanded "
                    "as `delay2`, `delay3`, etc. for additional ports."
                ),
                is_output_field=False,
                kind=AttributeKind.INPUT,
                unit="snapshot weighting units",
                default=0,
                required=False,
                group=ParameterGroup.OPERATION,
            ),
            ParameterType(
                name="cyclic_delay0",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.BOOL,
                display_name="Cyclic delay at bus 0",
                description=(
                    "Whether delayed energy wraps cyclically from end to start of the "
                    "optimization period. If False, energy is lost at the tail and "
                    "first snapshots receive nothing from delayed processes. "
                    "Auto-expanded as `cyclic_delay2`, `cyclic_delay3`, etc. for "
                    "additional ports."
                ),
                is_output_field=False,
                kind=AttributeKind.INPUT,
                default=True,
                required=False,
                group=ParameterGroup.OPERATION,
            ),
            ParameterType(
                name="delay1",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.INT,
                display_name="Delay at bus 1",
                description=(
                    "Delay of energy delivery to `bus1` in units of "
                    "`n.snapshot_weightings.generators`. Energy withdrawn at snapshot "
                    "`t` arrives at the first snapshot whose cumulative generator "
                    "weighting start is at least `delay1` units later. Auto-expanded "
                    "as `delay2`, `delay3`, etc. for additional ports."
                ),
                is_output_field=False,
                kind=AttributeKind.INPUT,
                unit="snapshot weighting units",
                default=0,
                required=False,
                group=ParameterGroup.OPERATION,
            ),
            ParameterType(
                name="cyclic_delay1",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.BOOL,
                display_name="Cyclic delay at bus 1",
                description=(
                    "Whether delayed energy wraps cyclically from end to start of the "
                    "optimization period. If False, energy is lost at the tail and "
                    "first snapshots receive nothing from delayed processes. "
                    "Auto-expanded as `cyclic_delay2`, `cyclic_delay3`, etc. for "
                    "additional ports."
                ),
                is_output_field=False,
                kind=AttributeKind.INPUT,
                default=True,
                required=False,
                group=ParameterGroup.OPERATION,
            ),
            ParameterType(
                name="stand_by_cost",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="Stand-by cost",
                description=(
                    "Stand-by cost for operating the process. This cost is incurred "
                    "whenever the status is 1 (including when dispatch decision is "
                    "zero). A static scalar, or a per-timestep series with one value "
                    "per timestep."
                ),
                series_support=SeriesSupport.OPTIONAL,
                is_output_field=False,
                kind=AttributeKind.INPUT,
                unit="currency/h",
                default=0.0,
                required=False,
                group=ParameterGroup.UNIT_COMMITMENT,
            ),
            ParameterType(
                name="committable",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.BOOL,
                display_name="Committable",
                description="Apply unit commitment constraints.",
                is_output_field=False,
                kind=AttributeKind.INPUT,
                default=False,
                required=False,
                group=ParameterGroup.UNIT_COMMITMENT,
            ),
            ParameterType(
                name="start_up_cost",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="Start-up cost",
                description=(
                    "Cost to start up the process. Only used if `committable=True`. A "
                    "static scalar, or a per-timestep series with one value per "
                    "timestep."
                ),
                series_support=SeriesSupport.OPTIONAL,
                is_output_field=False,
                kind=AttributeKind.INPUT,
                unit="currency",
                default=0,
                required=False,
                group=ParameterGroup.UNIT_COMMITMENT,
            ),
            ParameterType(
                name="shut_down_cost",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="Shut-down cost",
                description=(
                    "Cost to shut down the process. Only used if `committable=True`. "
                    "A static scalar, or a per-timestep series with one value per "
                    "timestep."
                ),
                series_support=SeriesSupport.OPTIONAL,
                is_output_field=False,
                kind=AttributeKind.INPUT,
                unit="currency",
                default=0,
                required=False,
                group=ParameterGroup.UNIT_COMMITMENT,
            ),
            ParameterType(
                name="min_up_time",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.INT,
                display_name="Min up time",
                description=(
                    "Minimum number of timesteps for status to be 1.  Only used if "
                    "`committable=True`. Does not consider snapshot weightings."
                ),
                is_output_field=False,
                kind=AttributeKind.INPUT,
                unit="timesteps",
                default=0,
                required=False,
                group=ParameterGroup.UNIT_COMMITMENT,
            ),
            ParameterType(
                name="min_down_time",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.INT,
                display_name="Min down time",
                description=(
                    "Minimum number of timesteps for status to be 0.  Only used if "
                    "`committable=True`. Does not consider snapshot weightings."
                ),
                is_output_field=False,
                kind=AttributeKind.INPUT,
                unit="timesteps",
                default=0,
                required=False,
                group=ParameterGroup.UNIT_COMMITMENT,
            ),
            ParameterType(
                name="up_time_before",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.INT,
                display_name="Up time before",
                description=(
                    "Number of timesteps that the process was online before the first "
                    "optimized timestep. Replaced by the solved status if earlier "
                    "timesteps were already optimized. Only used if "
                    "`committable=True`. Does not consider snapshot weightings."
                ),
                is_output_field=False,
                kind=AttributeKind.INPUT,
                unit="timesteps",
                default=1,
                required=False,
                group=ParameterGroup.UNIT_COMMITMENT,
            ),
            ParameterType(
                name="down_time_before",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.INT,
                display_name="Down time before",
                description=(
                    "Number of timesteps that the process was offline before the "
                    "first optimized timestep. Replaced by the solved status if "
                    "earlier timesteps were already optimized. Takes precedence over "
                    "`up_time_before` if positive. Only used if `committable=True`. "
                    "Does not consider snapshot weightings."
                ),
                is_output_field=False,
                kind=AttributeKind.INPUT,
                unit="timesteps",
                default=0,
                required=False,
                group=ParameterGroup.UNIT_COMMITMENT,
            ),
            ParameterType(
                name="ramp_limit_start_up",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="Ramp limit start-up",
                description=(
                    "Maximum increase at start up, per unit of `p_nom`. Only used if "
                    "`committable=True`. Ignored if NaN."
                ),
                is_output_field=False,
                kind=AttributeKind.INPUT,
                unit="per unit",
                default="NaN",
                required=False,
                group=ParameterGroup.UNIT_COMMITMENT,
            ),
            ParameterType(
                name="ramp_limit_shut_down",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="Ramp limit shut-down",
                description=(
                    "Maximum decrease at shut down, per unit of `p_nom`. Only used if "
                    "`committable=True`. Ignored if NaN."
                ),
                is_output_field=False,
                kind=AttributeKind.INPUT,
                unit="per unit",
                default="NaN",
                required=False,
                group=ParameterGroup.UNIT_COMMITMENT,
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
                series_support=SeriesSupport.REQUIRED,
                is_output_field=True,
                kind=AttributeKind.RESULT,
                default=1.0,
                required=False,
                group=ParameterGroup.UNIT_COMMITMENT,
            ),
            ParameterType(
                name="start_up",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="Start-up",
                description=(
                    "Whether the unit was started in the snapshot (1 is yes, 0 is "
                    "no). Only returned if `committable=True`."
                ),
                series_support=SeriesSupport.REQUIRED,
                is_output_field=True,
                kind=AttributeKind.RESULT,
                default=1.0,
                required=False,
                group=ParameterGroup.UNIT_COMMITMENT,
            ),
            ParameterType(
                name="shut_down",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="Shut-down",
                description=(
                    "Whether the unit was shut down in the snapshot (1 is yes, 0 is "
                    "no).  Only returned if `committable=True`."
                ),
                series_support=SeriesSupport.REQUIRED,
                is_output_field=True,
                kind=AttributeKind.RESULT,
                default=1.0,
                required=False,
                group=ParameterGroup.UNIT_COMMITMENT,
            ),
            ParameterType(
                name="maintainable",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.BOOL,
                display_name="Maintainable",
                description="Apply maintenance scheduling constraints.",
                is_output_field=False,
                kind=AttributeKind.INPUT,
                default=False,
                required=False,
                group=ParameterGroup.MAINTENANCE,
            ),
            ParameterType(
                name="maintenance_duration",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="Maintenance duration",
                description=(
                    "Elapsed time per maintenance event. Each event covers "
                    "consecutive snapshots whose weightings sum to at least this "
                    "value. Only if `maintainable=True`."
                ),
                is_output_field=False,
                kind=AttributeKind.INPUT,
                unit="hours",
                default=0,
                required=False,
                group=ParameterGroup.MAINTENANCE,
            ),
            ParameterType(
                name="maintenance_pu",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="Capacity unavailable during maintenance",
                description=(
                    "Fraction of capacity unavailable during maintenance (0-1). Only "
                    "if `maintainable=True`."
                ),
                is_output_field=False,
                kind=AttributeKind.INPUT,
                unit="per unit",
                default=1.0,
                required=False,
                group=ParameterGroup.MAINTENANCE,
            ),
            ParameterType(
                name="maintenance_events",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.INT,
                display_name="Maintenance events",
                description=(
                    "Number of required maintenance events per optimization horizon. "
                    "Only if `maintainable=True`."
                ),
                is_output_field=False,
                kind=AttributeKind.INPUT,
                default=1,
                required=False,
                group=ParameterGroup.MAINTENANCE,
            ),
            ParameterType(
                name="maintenance",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="Maintenance",
                description=(
                    "Maintenance status (1=in maintenance). Only returned if `maintainable=True`."
                ),
                series_support=SeriesSupport.REQUIRED,
                is_output_field=True,
                kind=AttributeKind.RESULT,
                default=0,
                required=False,
                group=ParameterGroup.MAINTENANCE,
            ),
            ParameterType(
                name="maintenance_start",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="Maintenance start",
                description=(
                    "Whether a maintenance event begins in the snapshot (1 is yes, 0 "
                    "is no). Only returned if `maintainable=True`."
                ),
                series_support=SeriesSupport.REQUIRED,
                is_output_field=True,
                kind=AttributeKind.RESULT,
                default=0,
                required=False,
                group=ParameterGroup.MAINTENANCE,
            ),
            ParameterType(
                name="p0",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="Active power at bus 0",
                description=("Power at `bus0` (positive if process is withdrawing from `bus0`)."),
                series_support=SeriesSupport.REQUIRED,
                is_output_field=True,
                kind=AttributeKind.RESULT,
                unit="MW",
                default=0.0,
                required=False,
                default_rank=1,
                group=ParameterGroup.RESULTS,
            ),
            ParameterType(
                name="p1",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="Active power at bus 1",
                description=("Power at `bus1` (positive if process is withdrawing from `bus1`)."),
                series_support=SeriesSupport.REQUIRED,
                is_output_field=True,
                kind=AttributeKind.RESULT,
                unit="MW",
                default=0.0,
                required=False,
                default_rank=2,
                group=ParameterGroup.RESULTS,
            ),
        ),
    ),
    ComponentType(
        name="Shape",
        framework_name=FRAMEWORK_NAME,
        url_token="shapes",
        description="Geographical shapes of network components.",  # noqa: E501
        display=ComponentTypeDisplay(
            glyph=TypeGlyph.SHAPE,
            rank=130,
            visibility=TypeVisibility.ON_EXPAND,
            section=ComponentTypeSection(slug=TypeSection.NETWORK, rank=50),
        ),
        parameter_types=(
            ParameterType(
                name="geometry",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.STRING,
                display_name="Geometry",
                description="Geometry WKT geometry string.",
                is_output_field=False,
                kind=AttributeKind.INPUT,
                required=False,
                group=ParameterGroup.BASICS,
            ),
            ParameterType(
                name="component",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.STRING,
                display_name="Component",
                description="Component type",
                is_output_field=False,
                kind=AttributeKind.INPUT,
                required=False,
                default_rank=1,
                group=ParameterGroup.BASICS,
            ),
            ParameterType(
                name="idx",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.STRING,
                display_name="Index",
                description="Name of the component in index.",
                is_output_field=False,
                kind=AttributeKind.INPUT,
                required=False,
                references=FieldReference(
                    kind=ReferenceKind.COMPONENT,
                    type_from_field="component",
                    strength=ReferenceStrength.ADVISORY,
                ),
                default_rank=2,
                group=ParameterGroup.BASICS,
            ),
            ParameterType(
                name="type",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.STRING,
                display_name="Type",
                description="Type of geometry",
                is_output_field=False,
                kind=AttributeKind.INPUT,
                required=False,
                default_rank=3,
                group=ParameterGroup.BASICS,
            ),
        ),
    ),
    ComponentType(
        name="ShuntImpedance",
        framework_name=FRAMEWORK_NAME,
        url_token="shunt_impedances",
        description="Shunt with voltage-dependent admittance.",  # noqa: E501
        display=ComponentTypeDisplay(
            glyph=TypeGlyph.SHUNT,
            rank=110,
            visibility=TypeVisibility.ON_EXPAND,
            section=ComponentTypeSection(slug=TypeSection.NODES, rank=10),
        ),
        parameter_types=(
            ParameterType(
                name="bus",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.STRING,
                display_name="Bus",
                description="Name of bus to which shunt impedance is attached.",
                is_output_field=False,
                kind=AttributeKind.INPUT,
                required=True,
                references=FieldReference(
                    kind=ReferenceKind.COMPONENT,
                    component_types=("Bus",),
                    strength=ReferenceStrength.REQUIRED,
                ),
                default_rank=1,
                group=ParameterGroup.BASICS,
            ),
            ParameterType(
                name="sign",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="Sign",
                description=("Power sign (sign convention so that `g>0` withdraws `p` from bus)"),
                is_output_field=False,
                kind=AttributeKind.INPUT,
                default=-1.0,
                required=False,
                group=ParameterGroup.BASICS,
            ),
            ParameterType(
                name="active",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.BOOL,
                display_name="Active",
                description="Whether to consider the component as active component or not",
                is_output_field=False,
                kind=AttributeKind.INPUT,
                default=True,
                required=False,
                group=ParameterGroup.BASICS,
            ),
            ParameterType(
                name="g",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="Conductance",
                description="Shunt conductivity.",
                is_output_field=False,
                kind=AttributeKind.INPUT,
                unit="Siemens",
                default=0.0,
                required=False,
                default_rank=2,
                group=ParameterGroup.ELECTRICAL,
            ),
            ParameterType(
                name="g_pu",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="G Pu",
                description="Calculated from `g` and `n.buses.v_nom`",
                is_output_field=True,
                kind=AttributeKind.RESULT,
                unit="per unit",
                default=0.0,
                required=False,
                group=ParameterGroup.ELECTRICAL,
                paired_input="g",
            ),
            ParameterType(
                name="b",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="Susceptance",
                description="Shunt susceptance.",
                is_output_field=False,
                kind=AttributeKind.INPUT,
                unit="Siemens",
                default=0.0,
                required=False,
                default_rank=3,
                group=ParameterGroup.ELECTRICAL,
            ),
            ParameterType(
                name="b_pu",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="B Pu",
                description="Calculated from `b` and `n.buses.v_nom`",
                is_output_field=True,
                kind=AttributeKind.RESULT,
                unit="per unit",
                default=0.0,
                required=False,
                group=ParameterGroup.ELECTRICAL,
                paired_input="b",
            ),
            ParameterType(
                name="p",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="Active power",
                description="Active power at bus (positive if net load)",
                series_support=SeriesSupport.REQUIRED,
                is_output_field=True,
                kind=AttributeKind.RESULT,
                unit="MW",
                default=0.0,
                required=False,
                default_rank=1,
                group=ParameterGroup.RESULTS,
            ),
            ParameterType(
                name="q",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="Reactive power",
                description="Reactive power (positive if net generation)",
                series_support=SeriesSupport.REQUIRED,
                is_output_field=True,
                kind=AttributeKind.RESULT,
                unit="MVar",
                default=0.0,
                required=False,
                default_rank=2,
                group=ParameterGroup.RESULTS,
            ),
        ),
    ),
    ComponentType(
        name="StorageUnit",
        framework_name=FRAMEWORK_NAME,
        url_token="storage_units",
        description="Storage units enable inter-temporal energy shifting with fixed nominal-energy-to-nominal-power ratio.",  # noqa: E501
        display=ComponentTypeDisplay(
            glyph=TypeGlyph.STORAGE_UNIT,
            rank=70,
            visibility=TypeVisibility.ALWAYS,
            section=ComponentTypeSection(slug=TypeSection.STORAGE, rank=40),
        ),
        parameter_types=(
            ParameterType(
                name="bus",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.STRING,
                display_name="Bus",
                description="Name of bus to which storage unit is attached.",
                is_output_field=False,
                kind=AttributeKind.INPUT,
                required=True,
                references=FieldReference(
                    kind=ReferenceKind.COMPONENT,
                    component_types=("Bus",),
                    strength=ReferenceStrength.REQUIRED,
                ),
                default_rank=1,
                group=ParameterGroup.BASICS,
            ),
            ParameterType(
                name="type",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.STRING,
                display_name="Type",
                description="Placeholder for storage unit type. Not yet implemented.",
                is_output_field=False,
                kind=AttributeKind.INPUT,
                required=False,
                group=ParameterGroup.BASICS,
            ),
            ParameterType(
                name="sign",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="Sign",
                description="Sign denoting the orientation of the dispatch variable.",
                is_output_field=False,
                kind=AttributeKind.INPUT,
                default=1,
                required=False,
                group=ParameterGroup.BASICS,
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
                is_output_field=False,
                kind=AttributeKind.INPUT,
                required=False,
                references=FieldReference(
                    kind=ReferenceKind.COMPONENT,
                    component_types=("Carrier",),
                    strength=ReferenceStrength.ADVISORY,
                ),
                default_rank=2,
                group=ParameterGroup.BASICS,
            ),
            ParameterType(
                name="active",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.BOOL,
                display_name="Active",
                description="Whether to consider the component in optimisation or not",
                is_output_field=False,
                kind=AttributeKind.INPUT,
                default=True,
                required=False,
                group=ParameterGroup.BASICS,
            ),
            ParameterType(
                name="control",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.STRING,
                display_name="Control",
                description=('P,Q,V control strategy for PF, must be "PQ", "PV" or "Slack".'),
                is_output_field=False,
                kind=AttributeKind.INPUT,
                default="PQ",
                required=False,
                group=ParameterGroup.ELECTRICAL,
            ),
            ParameterType(
                name="q_set",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="Set reactive power",
                description=(
                    "Reactive power set point (for power flow only) A static scalar, "
                    "or a per-timestep series with one value per timestep."
                ),
                series_support=SeriesSupport.OPTIONAL,
                is_output_field=False,
                kind=AttributeKind.INPUT,
                unit="MVar",
                default=0,
                required=False,
                group=ParameterGroup.ELECTRICAL,
            ),
            ParameterType(
                name="q",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="Reactive power",
                description="Reactive power (positive if net generation)",
                series_support=SeriesSupport.REQUIRED,
                is_output_field=True,
                kind=AttributeKind.RESULT,
                unit="MVar",
                default=0,
                required=False,
                group=ParameterGroup.ELECTRICAL,
                paired_input="q_set",
            ),
            ParameterType(
                name="p_nom",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="Power",
                description=(
                    "Nominal power for limits on `p` in optimisation. Ignored if "
                    "`p_nom_extendable=True`."
                ),
                is_output_field=False,
                kind=AttributeKind.VARIABLE,
                unit="MW",
                default=0,
                required=False,
                default_rank=3,
                group=ParameterGroup.CAPACITY,
            ),
            ParameterType(
                name="p_nom_opt",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="Optimised power",
                description="Optimised nominal power.",
                is_output_field=True,
                kind=AttributeKind.RESULT,
                unit="MW",
                default=0,
                required=False,
                default_rank=3,
                group=ParameterGroup.CAPACITY,
                paired_input="p_nom",
            ),
            ParameterType(
                name="p_nom_mod",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="Module size",
                description=(
                    "Nominal power of the storage unit module. Introduces integer variables if set."
                ),
                is_output_field=False,
                kind=AttributeKind.INPUT,
                unit="MW",
                default=0,
                required=False,
                group=ParameterGroup.CAPACITY,
            ),
            ParameterType(
                name="p_nom_extendable",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.BOOL,
                display_name="Extendable",
                description=("Switch to allow capacity `p_nom` to be extended in optimisation."),
                is_output_field=False,
                kind=AttributeKind.INPUT,
                default=False,
                required=False,
                default_rank=4,
                group=ParameterGroup.CAPACITY,
            ),
            ParameterType(
                name="p_nom_min",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="Min power",
                description=("If `p_nom_extendable=True`, set the minimum value of `p_nom_opt`."),
                is_output_field=False,
                kind=AttributeKind.INPUT,
                unit="MW",
                default=0,
                required=False,
                group=ParameterGroup.CAPACITY,
            ),
            ParameterType(
                name="p_nom_max",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="Max power",
                description=("If `p_nom_extendable=True`, set the maximum value of `p_nom_opt`."),
                is_output_field=False,
                kind=AttributeKind.INPUT,
                unit="MW",
                default="Infinity",
                required=False,
                group=ParameterGroup.CAPACITY,
            ),
            ParameterType(
                name="p_nom_set",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="Fixed power",
                description="If `p_nom_extendable=True`, set the value of `p_nom_opt`.",
                is_output_field=False,
                kind=AttributeKind.INPUT,
                unit="MW",
                required=False,
                group=ParameterGroup.CAPACITY,
            ),
            ParameterType(
                name="build_year",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.INT,
                display_name="Build year",
                description="Build year",
                is_output_field=False,
                kind=AttributeKind.INPUT,
                unit="year",
                default=0,
                required=False,
                group=ParameterGroup.CAPACITY,
            ),
            ParameterType(
                name="lifetime",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="Lifetime",
                description="Lifetime",
                is_output_field=False,
                kind=AttributeKind.INPUT,
                unit="years",
                default="Infinity",
                required=False,
                group=ParameterGroup.CAPACITY,
            ),
            ParameterType(
                name="max_hours",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="Duration",
                description=(
                    "Maximum state of charge capacity in terms of hours at full "
                    "output power capacity `p_nom`"
                ),
                is_output_field=False,
                kind=AttributeKind.INPUT,
                unit="hours",
                default=1,
                required=False,
                default_rank=5,
                group=ParameterGroup.CAPACITY,
            ),
            ParameterType(
                name="spill_cost",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="Spill cost",
                description=(
                    "Cost of spilling 1 MWh A static scalar, or a per-timestep series "
                    "with one value per timestep."
                ),
                series_support=SeriesSupport.OPTIONAL,
                is_output_field=False,
                kind=AttributeKind.INPUT,
                unit="currency/MWh",
                default=0,
                required=False,
                group=ParameterGroup.COSTS,
            ),
            ParameterType(
                name="marginal_cost",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="Marginal cost",
                description=(
                    "Marginal cost of production (discharge) of 1 MWh. A static "
                    "scalar, or a per-timestep series with one value per timestep."
                ),
                series_support=SeriesSupport.OPTIONAL,
                is_output_field=False,
                kind=AttributeKind.INPUT,
                unit="currency/MWh",
                default=0,
                required=False,
                curve=CurveSupport(x="p_dispatch_pu", scaled_by="p_nom"),
                default_rank=7,
                group=ParameterGroup.COSTS,
            ),
            ParameterType(
                name="marginal_cost_piecewise_opt",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="Marginal Cost Piecewise Opt",
                description="Optimised marginal cost when using piecewise linearisation.",
                series_support=SeriesSupport.REQUIRED,
                is_output_field=True,
                kind=AttributeKind.RESULT,
                unit="currency/MWh",
                default=0.0,
                required=False,
                group=ParameterGroup.COSTS,
                paired_input="marginal_cost",
            ),
            ParameterType(
                name="marginal_cost_quadratic",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="Quadratic marginal cost",
                description=(
                    "Quadratic marginal cost of production (discharge) of 1 MWh. A "
                    "static scalar, or a per-timestep series with one value per "
                    "timestep."
                ),
                series_support=SeriesSupport.OPTIONAL,
                is_output_field=False,
                kind=AttributeKind.INPUT,
                unit="currency/MW\u00b2h",
                default=0,
                required=False,
                group=ParameterGroup.COSTS,
            ),
            ParameterType(
                name="marginal_cost_storage",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="Storage marginal cost",
                description=(
                    "Marginal cost of energy storage of 1 MWh for one hour. A static "
                    "scalar, or a per-timestep series with one value per timestep."
                ),
                series_support=SeriesSupport.OPTIONAL,
                is_output_field=False,
                kind=AttributeKind.INPUT,
                unit="currency/MWh/h",
                default=0,
                required=False,
                group=ParameterGroup.COSTS,
            ),
            ParameterType(
                name="capital_cost",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="Capital cost",
                description=(
                    "Fixed period costs of extending `p_nom` by 1 MW (e.g. annuitized "
                    "investment costs). Used directly unless `overnight_cost` is "
                    "specified."
                ),
                is_output_field=False,
                kind=AttributeKind.INPUT,
                unit="currency/MW",
                default=0,
                required=False,
                curve=CurveSupport(x="p_nom"),
                default_rank=6,
                group=ParameterGroup.COSTS,
            ),
            ParameterType(
                name="capital_cost_piecewise_opt",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="Capital Cost Piecewise Opt",
                description="Optimised capital cost when using piecewise linearisation.",
                is_output_field=True,
                kind=AttributeKind.RESULT,
                unit="currency/MW",
                default=0.0,
                required=False,
                group=ParameterGroup.COSTS,
                paired_input="capital_cost",
            ),
            ParameterType(
                name="overnight_cost",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="Overnight cost",
                description=(
                    "Overnight (upfront) investment cost per MW. If specified, PyPSA "
                    "calculates annuity using `discount_rate` and `lifetime`. Takes "
                    "precedence over `capital_cost`."
                ),
                is_output_field=False,
                kind=AttributeKind.INPUT,
                unit="currency/MW",
                default="NaN",
                required=False,
                group=ParameterGroup.COSTS,
            ),
            ParameterType(
                name="discount_rate",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="Discount rate",
                description=(
                    "Discount rate for annuity calculation when using "
                    "`overnight_cost`. Supports 0% rate (simple depreciation)."
                ),
                is_output_field=False,
                kind=AttributeKind.INPUT,
                unit="per unit",
                default="NaN",
                required=False,
                group=ParameterGroup.COSTS,
            ),
            ParameterType(
                name="fom_cost",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="Fixed O&M cost",
                description=(
                    "Fixed period operation and maintenance costs per MW, added to "
                    "annuitized investment cost."
                ),
                is_output_field=False,
                kind=AttributeKind.INPUT,
                unit="currency/MW",
                default=0,
                required=False,
                group=ParameterGroup.COSTS,
            ),
            ParameterType(
                name="p_min_pu",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="Min output",
                description=(
                    "The minimum output for each snapshot per unit of `p_nom` for the "
                    "optimisation. Negative sign implies storing mode withdrawing "
                    "power from bus. A static scalar, or a per-timestep series with "
                    "one value per timestep."
                ),
                series_support=SeriesSupport.OPTIONAL,
                is_output_field=False,
                kind=AttributeKind.INPUT,
                unit="per unit",
                default=-1,
                required=False,
                group=ParameterGroup.OPERATION,
            ),
            ParameterType(
                name="mu_lower",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="Mu Lower",
                description=(
                    "Shadow price of lower p_nom limit. On a network with stochastic "
                    "scenarios, the shadow price of each stochastic scenario is "
                    "multiplied by the weight of that stochastic scenario."
                ),
                series_support=SeriesSupport.REQUIRED,
                is_output_field=True,
                kind=AttributeKind.RESULT,
                unit="currency/MWh",
                required=False,
                group=ParameterGroup.OPERATION,
                paired_input="p_min_pu",
            ),
            ParameterType(
                name="p_max_pu",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="Max output",
                description=(
                    "The maximum output for each snapshot per unit of `p_nom` for the "
                    "optimisation. Positive sign implies discharging mode injecting "
                    "power into bus. A static scalar, or a per-timestep series with "
                    "one value per timestep."
                ),
                series_support=SeriesSupport.OPTIONAL,
                is_output_field=False,
                kind=AttributeKind.INPUT,
                unit="per unit",
                default=1,
                required=False,
                group=ParameterGroup.OPERATION,
            ),
            ParameterType(
                name="mu_upper",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="Mu Upper",
                description=(
                    "Shadow price of upper p_nom limit. On a network with stochastic "
                    "scenarios, the shadow price of each stochastic scenario is "
                    "multiplied by the weight of that stochastic scenario."
                ),
                series_support=SeriesSupport.REQUIRED,
                is_output_field=True,
                kind=AttributeKind.RESULT,
                unit="currency/MWh",
                required=False,
                group=ParameterGroup.OPERATION,
                paired_input="p_max_pu",
            ),
            ParameterType(
                name="p_set",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="Set output",
                description=(
                    "Active power set point. Sets p directly in power flow. In LOPF "
                    "optimisation constrains net power (p_dispatch - p_store) A "
                    "static scalar, or a per-timestep series with one value per "
                    "timestep."
                ),
                series_support=SeriesSupport.OPTIONAL,
                is_output_field=False,
                kind=AttributeKind.INPUT,
                unit="MW",
                required=False,
                group=ParameterGroup.OPERATION,
            ),
            ParameterType(
                name="p",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="Net power",
                description="Active power at bus (positive if net generation)",
                series_support=SeriesSupport.REQUIRED,
                is_output_field=True,
                kind=AttributeKind.RESULT,
                unit="MW",
                default=0,
                required=False,
                default_rank=1,
                group=ParameterGroup.OPERATION,
                paired_input="p_set",
            ),
            ParameterType(
                name="p_dispatch_set",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="Set discharging",
                description=(
                    "Active power dispatch set point (for optimisation only) A static "
                    "scalar, or a per-timestep series with one value per timestep."
                ),
                series_support=SeriesSupport.OPTIONAL,
                is_output_field=False,
                kind=AttributeKind.INPUT,
                unit="MW",
                default="NaN",
                required=False,
                group=ParameterGroup.OPERATION,
            ),
            ParameterType(
                name="p_dispatch",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="Discharging power",
                description="Active power dispatch at bus",
                series_support=SeriesSupport.REQUIRED,
                is_output_field=True,
                kind=AttributeKind.VARIABLE,
                unit="MW",
                default=0,
                required=False,
                group=ParameterGroup.OPERATION,
                paired_input="p_dispatch_set",
            ),
            ParameterType(
                name="p_store_set",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="Set charging",
                description=(
                    "Active power charging set point (for optimisation only) A static "
                    "scalar, or a per-timestep series with one value per timestep."
                ),
                series_support=SeriesSupport.OPTIONAL,
                is_output_field=False,
                kind=AttributeKind.INPUT,
                unit="MW",
                default="NaN",
                required=False,
                group=ParameterGroup.OPERATION,
            ),
            ParameterType(
                name="p_store",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="Charging power",
                description="Active power charging at bus",
                series_support=SeriesSupport.REQUIRED,
                is_output_field=True,
                kind=AttributeKind.VARIABLE,
                unit="MW",
                default=0,
                required=False,
                group=ParameterGroup.OPERATION,
                paired_input="p_store_set",
            ),
            ParameterType(
                name="state_of_charge_initial",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="Initial state of charge",
                description="State of charge before the snapshots in the optimisation.",
                is_output_field=False,
                kind=AttributeKind.INPUT,
                unit="MWh",
                default=0,
                required=False,
                default_rank=11,
                group=ParameterGroup.STORAGE,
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
                is_output_field=False,
                kind=AttributeKind.INPUT,
                default=False,
                required=False,
                group=ParameterGroup.STORAGE,
            ),
            ParameterType(
                name="state_of_charge_set",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="Set state of charge",
                description=(
                    "State of charge set points for snapshots in the optimisation. A "
                    "static scalar, or a per-timestep series with one value per "
                    "timestep."
                ),
                series_support=SeriesSupport.OPTIONAL,
                is_output_field=False,
                kind=AttributeKind.INPUT,
                unit="MWh",
                default="NaN",
                required=False,
                group=ParameterGroup.STORAGE,
            ),
            ParameterType(
                name="state_of_charge",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="State of charge",
                description="State of charge as calculated by the optimisation.",
                series_support=SeriesSupport.REQUIRED,
                is_output_field=True,
                kind=AttributeKind.VARIABLE,
                unit="MWh",
                default="NaN",
                required=False,
                default_rank=2,
                group=ParameterGroup.STORAGE,
                paired_input="state_of_charge_set",
            ),
            ParameterType(
                name="mu_state_of_charge_set",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="Mu State Of Charge Set",
                description=(
                    "Shadow price of fixed state of charge state_of_charge_set. On a "
                    "network with stochastic scenarios, the shadow price of each "
                    "stochastic scenario is multiplied by the weight of that "
                    "stochastic scenario."
                ),
                series_support=SeriesSupport.REQUIRED,
                is_output_field=True,
                kind=AttributeKind.RESULT,
                unit="currency/MWh",
                required=False,
                group=ParameterGroup.STORAGE,
                paired_input="state_of_charge_set",
            ),
            ParameterType(
                name="cyclic_state_of_charge",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.BOOL,
                display_name="Cyclic state of charge",
                description=(
                    "Switch: if True, then `state_of_charge_initial` is ignored and "
                    "the initial state of charge is set to the final state of charge "
                    "for the group of snapshots in the optimisation (`soc[-1] = "
                    "soc[len(snapshots)-1]`)."
                ),
                is_output_field=False,
                kind=AttributeKind.INPUT,
                default=False,
                required=False,
                default_rank=10,
                group=ParameterGroup.STORAGE,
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
                is_output_field=False,
                kind=AttributeKind.INPUT,
                default=False,
                required=False,
                group=ParameterGroup.STORAGE,
            ),
            ParameterType(
                name="efficiency_store",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="Charge efficiency",
                description=(
                    "Efficiency of storage on the way into the storage. A static "
                    "scalar, or a per-timestep series with one value per timestep."
                ),
                series_support=SeriesSupport.OPTIONAL,
                is_output_field=False,
                kind=AttributeKind.INPUT,
                unit="per unit",
                default=1,
                required=False,
                default_rank=8,
                group=ParameterGroup.STORAGE,
            ),
            ParameterType(
                name="efficiency_dispatch",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="Discharge efficiency",
                description=(
                    "Efficiency of storage on the way out of the storage. A static "
                    "scalar, or a per-timestep series with one value per timestep."
                ),
                series_support=SeriesSupport.OPTIONAL,
                is_output_field=False,
                kind=AttributeKind.INPUT,
                unit="per unit",
                default=1,
                required=False,
                default_rank=9,
                group=ParameterGroup.STORAGE,
            ),
            ParameterType(
                name="standing_loss",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="Standing loss",
                description=(
                    "Losses per hour to state of charge. A static scalar, or a "
                    "per-timestep series with one value per timestep."
                ),
                series_support=SeriesSupport.OPTIONAL,
                is_output_field=False,
                kind=AttributeKind.INPUT,
                unit="per unit",
                default=0,
                required=False,
                group=ParameterGroup.STORAGE,
            ),
            ParameterType(
                name="inflow",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="Inflow",
                description=(
                    "Inflow to the state of charge (e.g. due to river inflow in hydro "
                    "reservoir). A static scalar, or a per-timestep series with one "
                    "value per timestep."
                ),
                series_support=SeriesSupport.OPTIONAL,
                is_output_field=False,
                kind=AttributeKind.INPUT,
                unit="MW",
                default=0,
                required=False,
                group=ParameterGroup.STORAGE,
            ),
            ParameterType(
                name="spill",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="Spill",
                description=(
                    "Spillage for each snapshot (e.g. hydro-dam letting water flow "
                    "over the spillway without generating electricity)."
                ),
                series_support=SeriesSupport.REQUIRED,
                is_output_field=True,
                kind=AttributeKind.RESULT,
                unit="MW",
                default=0,
                required=False,
                group=ParameterGroup.STORAGE,
                paired_input="inflow",
            ),
            ParameterType(
                name="mu_energy_balance",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="Mu Energy Balance",
                description=(
                    "Shadow price of storage consistency equations. On a network with "
                    "stochastic scenarios, the shadow price of each stochastic "
                    "scenario is multiplied by the weight of that stochastic "
                    "scenario."
                ),
                series_support=SeriesSupport.REQUIRED,
                is_output_field=True,
                kind=AttributeKind.RESULT,
                unit="currency/MWh",
                required=False,
                group=ParameterGroup.STORAGE,
            ),
        ),
    ),
    ComponentType(
        name="Store",
        framework_name=FRAMEWORK_NAME,
        url_token="stores",
        description="Stores provide fundamental inter-temporal storage functionality not limited in charging or discharging power.",  # noqa: E501
        display=ComponentTypeDisplay(
            glyph=TypeGlyph.STORE,
            rank=80,
            visibility=TypeVisibility.ALWAYS,
            section=ComponentTypeSection(slug=TypeSection.STORAGE, rank=40),
        ),
        parameter_types=(
            ParameterType(
                name="bus",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.STRING,
                display_name="Bus",
                description="Name of bus to which store is attached.",
                is_output_field=False,
                kind=AttributeKind.INPUT,
                required=True,
                references=FieldReference(
                    kind=ReferenceKind.COMPONENT,
                    component_types=("Bus",),
                    strength=ReferenceStrength.REQUIRED,
                ),
                default_rank=1,
                group=ParameterGroup.BASICS,
            ),
            ParameterType(
                name="type",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.STRING,
                display_name="Type",
                description="Placeholder for store type. Not yet implemented.",
                is_output_field=False,
                kind=AttributeKind.INPUT,
                required=False,
                group=ParameterGroup.BASICS,
            ),
            ParameterType(
                name="carrier",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.STRING,
                display_name="Carrier",
                description="Carrier of the store.",
                is_output_field=False,
                kind=AttributeKind.INPUT,
                required=False,
                references=FieldReference(
                    kind=ReferenceKind.COMPONENT,
                    component_types=("Carrier",),
                    strength=ReferenceStrength.ADVISORY,
                ),
                default_rank=2,
                group=ParameterGroup.BASICS,
            ),
            ParameterType(
                name="sign",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="Sign",
                description="Sign denoting orientation of the energy variable (`e`).",
                is_output_field=False,
                kind=AttributeKind.INPUT,
                default=1,
                required=False,
                group=ParameterGroup.BASICS,
            ),
            ParameterType(
                name="active",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.BOOL,
                display_name="Active",
                description="Whether to consider the component in optimisation or not",
                is_output_field=False,
                kind=AttributeKind.INPUT,
                default=True,
                required=False,
                group=ParameterGroup.BASICS,
            ),
            ParameterType(
                name="q_set",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="Set reactive power",
                description=(
                    "Reactive power set point (for power flow only) A static scalar, "
                    "or a per-timestep series with one value per timestep."
                ),
                series_support=SeriesSupport.OPTIONAL,
                is_output_field=False,
                kind=AttributeKind.INPUT,
                unit="MVar",
                default=0,
                required=False,
                group=ParameterGroup.ELECTRICAL,
            ),
            ParameterType(
                name="q",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="Reactive power",
                description="Reactive power (positive if net supply)",
                series_support=SeriesSupport.REQUIRED,
                is_output_field=True,
                kind=AttributeKind.RESULT,
                unit="MVar",
                default=0,
                required=False,
                group=ParameterGroup.ELECTRICAL,
                paired_input="q_set",
            ),
            ParameterType(
                name="e_nom",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="Energy capacity",
                description=(
                    "Nominal energy capacity (i.e. limit on `e`). Ignored if "
                    "`e_nom_extendable=True`."
                ),
                is_output_field=False,
                kind=AttributeKind.VARIABLE,
                unit="MWh",
                default=0,
                required=False,
                default_rank=3,
                group=ParameterGroup.CAPACITY,
            ),
            ParameterType(
                name="e_nom_opt",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="Optimised energy capacity",
                description="Optimised nominal energy capacity outputed by optimisation.",
                is_output_field=True,
                kind=AttributeKind.RESULT,
                unit="MWh",
                default=0,
                required=False,
                default_rank=3,
                group=ParameterGroup.CAPACITY,
                paired_input="e_nom",
            ),
            ParameterType(
                name="e_nom_mod",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="Module size",
                description=(
                    "Nominal energy capacity of the store module. Introduces integer "
                    "variables if set."
                ),
                is_output_field=False,
                kind=AttributeKind.INPUT,
                unit="MWh",
                default=0,
                required=False,
                group=ParameterGroup.CAPACITY,
            ),
            ParameterType(
                name="e_nom_extendable",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.BOOL,
                display_name="Extendable",
                description=("Switch to allow capacity `e_nom` to be extended in optimisation."),
                is_output_field=False,
                kind=AttributeKind.INPUT,
                default=False,
                required=False,
                default_rank=4,
                group=ParameterGroup.CAPACITY,
            ),
            ParameterType(
                name="e_nom_min",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="Min energy capacity",
                description=("If `e_nom_extendable=True`, set the minimum value of `e_nom_opt`."),
                is_output_field=False,
                kind=AttributeKind.INPUT,
                unit="MWh",
                default=0,
                required=False,
                group=ParameterGroup.CAPACITY,
            ),
            ParameterType(
                name="e_nom_max",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="Max energy capacity",
                description=("If `e_nom_extendable=True`, set the maximum value of `e_nom_opt`."),
                is_output_field=False,
                kind=AttributeKind.INPUT,
                unit="MWh",
                default="Infinity",
                required=False,
                default_rank=5,
                group=ParameterGroup.CAPACITY,
            ),
            ParameterType(
                name="e_nom_set",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="Fixed energy capacity",
                description="If `e_nom_extendable=True`, set the value of `e_nom_opt`.",
                is_output_field=False,
                kind=AttributeKind.INPUT,
                unit="MWh",
                required=False,
                group=ParameterGroup.CAPACITY,
            ),
            ParameterType(
                name="build_year",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.INT,
                display_name="Build year",
                description="Build year",
                is_output_field=False,
                kind=AttributeKind.INPUT,
                unit="year",
                default=0,
                required=False,
                group=ParameterGroup.CAPACITY,
            ),
            ParameterType(
                name="lifetime",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="Lifetime",
                description="Lifetime",
                is_output_field=False,
                kind=AttributeKind.INPUT,
                unit="years",
                default="Infinity",
                required=False,
                group=ParameterGroup.CAPACITY,
            ),
            ParameterType(
                name="marginal_cost",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="Marginal cost",
                description=(
                    "Marginal cost of net dispatch of 1 MWh (positive `p` incurs "
                    "cost; negative `p` is credited). A static scalar, or a "
                    "per-timestep series with one value per timestep."
                ),
                series_support=SeriesSupport.OPTIONAL,
                is_output_field=False,
                kind=AttributeKind.INPUT,
                unit="currency/MWh",
                default=0,
                required=False,
                curve=CurveSupport(x="p_pu", scaled_by="e_nom"),
                default_rank=7,
                group=ParameterGroup.COSTS,
            ),
            ParameterType(
                name="marginal_cost_piecewise_opt",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="Marginal Cost Piecewise Opt",
                description="Optimised marginal cost when using piecewise linearisation.",
                series_support=SeriesSupport.REQUIRED,
                is_output_field=True,
                kind=AttributeKind.RESULT,
                unit="currency/MWh",
                default=0.0,
                required=False,
                group=ParameterGroup.COSTS,
                paired_input="marginal_cost",
            ),
            ParameterType(
                name="marginal_cost_quadratic",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="Quadratic marginal cost",
                description=(
                    "Quadratic marginal cost of net dispatch of 1 MWh. A static "
                    "scalar, or a per-timestep series with one value per timestep."
                ),
                series_support=SeriesSupport.OPTIONAL,
                is_output_field=False,
                kind=AttributeKind.INPUT,
                unit="currency/MW\u00b2h",
                default=0,
                required=False,
                group=ParameterGroup.COSTS,
            ),
            ParameterType(
                name="marginal_cost_storage",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="Storage marginal cost",
                description=(
                    "Marginal cost of energy storage of 1 MWh for one hour. A static "
                    "scalar, or a per-timestep series with one value per timestep."
                ),
                series_support=SeriesSupport.OPTIONAL,
                is_output_field=False,
                kind=AttributeKind.INPUT,
                unit="currency/MWh/h",
                default=0,
                required=False,
                group=ParameterGroup.COSTS,
            ),
            ParameterType(
                name="capital_cost",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="Capital cost",
                description=(
                    "Fixed period costs of extending `e_nom` by 1 MWh (e.g. "
                    "annuitized investment costs). Used directly unless "
                    "`overnight_cost` is specified."
                ),
                is_output_field=False,
                kind=AttributeKind.INPUT,
                unit="currency/MWh",
                default=0,
                required=False,
                curve=CurveSupport(x="e_nom"),
                default_rank=6,
                group=ParameterGroup.COSTS,
            ),
            ParameterType(
                name="capital_cost_piecewise_opt",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="Capital Cost Piecewise Opt",
                description="Optimised capital cost when using piecewise linearisation.",
                is_output_field=True,
                kind=AttributeKind.RESULT,
                unit="currency/MWh",
                default=0.0,
                required=False,
                group=ParameterGroup.COSTS,
                paired_input="capital_cost",
            ),
            ParameterType(
                name="overnight_cost",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="Overnight cost",
                description=(
                    "Overnight (upfront) investment cost per MWh. If specified, PyPSA "
                    "calculates annuity using `discount_rate` and `lifetime`. Takes "
                    "precedence over `capital_cost`."
                ),
                is_output_field=False,
                kind=AttributeKind.INPUT,
                unit="currency/MWh",
                default="NaN",
                required=False,
                group=ParameterGroup.COSTS,
            ),
            ParameterType(
                name="discount_rate",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="Discount rate",
                description=(
                    "Discount rate for annuity calculation when using "
                    "`overnight_cost`. Supports 0% rate (simple depreciation)."
                ),
                is_output_field=False,
                kind=AttributeKind.INPUT,
                unit="per unit",
                default="NaN",
                required=False,
                group=ParameterGroup.COSTS,
            ),
            ParameterType(
                name="fom_cost",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="Fixed O&M cost",
                description=(
                    "Fixed period operation and maintenance costs per MWh, added to "
                    "annuitized investment cost."
                ),
                is_output_field=False,
                kind=AttributeKind.INPUT,
                unit="currency/MWh",
                default=0,
                required=False,
                group=ParameterGroup.COSTS,
            ),
            ParameterType(
                name="p_set",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="Set output",
                description=(
                    "Active power set point (for optimisation and power flow) A "
                    "static scalar, or a per-timestep series with one value per "
                    "timestep."
                ),
                series_support=SeriesSupport.OPTIONAL,
                is_output_field=False,
                kind=AttributeKind.INPUT,
                unit="MW",
                required=False,
                group=ParameterGroup.OPERATION,
            ),
            ParameterType(
                name="p",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="Active power",
                description="Power at bus (positive if net supply)",
                series_support=SeriesSupport.REQUIRED,
                is_output_field=True,
                kind=AttributeKind.VARIABLE,
                unit="MW",
                default=0,
                required=False,
                default_rank=2,
                group=ParameterGroup.OPERATION,
                paired_input="p_set",
            ),
            ParameterType(
                name="e_min_pu",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="Min energy level",
                description=(
                    "Minimal value of `e` relative to `e_nom` for the optimisation. A "
                    "static scalar, or a per-timestep series with one value per "
                    "timestep."
                ),
                series_support=SeriesSupport.OPTIONAL,
                is_output_field=False,
                kind=AttributeKind.INPUT,
                unit="per unit",
                default=0,
                required=False,
                group=ParameterGroup.STORAGE,
            ),
            ParameterType(
                name="mu_lower",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="Mu Lower",
                description=(
                    "Shadow price of lower `e_nom` limit. On a network with "
                    "stochastic scenarios, the shadow price of each stochastic "
                    "scenario is multiplied by the weight of that stochastic "
                    "scenario."
                ),
                series_support=SeriesSupport.REQUIRED,
                is_output_field=True,
                kind=AttributeKind.RESULT,
                unit="currency/MWh",
                required=False,
                group=ParameterGroup.STORAGE,
                paired_input="e_min_pu",
            ),
            ParameterType(
                name="e_max_pu",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="Max energy level",
                description=(
                    "Maximal value of `e` relative to `e_nom` for the optimisation. A "
                    "static scalar, or a per-timestep series with one value per "
                    "timestep."
                ),
                series_support=SeriesSupport.OPTIONAL,
                is_output_field=False,
                kind=AttributeKind.INPUT,
                unit="per unit",
                default=1,
                required=False,
                group=ParameterGroup.STORAGE,
            ),
            ParameterType(
                name="mu_upper",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="Mu Upper",
                description=(
                    "Shadow price of upper `e_nom` limit. On a network with "
                    "stochastic scenarios, the shadow price of each stochastic "
                    "scenario is multiplied by the weight of that stochastic "
                    "scenario."
                ),
                series_support=SeriesSupport.REQUIRED,
                is_output_field=True,
                kind=AttributeKind.RESULT,
                unit="currency/MWh",
                required=False,
                group=ParameterGroup.STORAGE,
                paired_input="e_max_pu",
            ),
            ParameterType(
                name="e_initial",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="Initial energy",
                description="Energy before the snapshots in the optimisation.",
                is_output_field=False,
                kind=AttributeKind.INPUT,
                unit="MWh",
                default=0,
                required=False,
                default_rank=9,
                group=ParameterGroup.STORAGE,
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
                is_output_field=False,
                kind=AttributeKind.INPUT,
                default=False,
                required=False,
                group=ParameterGroup.STORAGE,
            ),
            ParameterType(
                name="e_cyclic",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.BOOL,
                display_name="Cyclic",
                description=(
                    "Switch: if True, then `e_initial` is ignored and the initial "
                    "energy is set to the final energy for the group of snapshots in "
                    "the optimisation."
                ),
                is_output_field=False,
                kind=AttributeKind.INPUT,
                default=False,
                required=False,
                default_rank=8,
                group=ParameterGroup.STORAGE,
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
                is_output_field=False,
                kind=AttributeKind.INPUT,
                default=False,
                required=False,
                group=ParameterGroup.STORAGE,
            ),
            ParameterType(
                name="e_set",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="Set energy",
                description=(
                    "Fixed energy filling level set point (for optimisation only) A "
                    "static scalar, or a per-timestep series with one value per "
                    "timestep."
                ),
                series_support=SeriesSupport.OPTIONAL,
                is_output_field=False,
                kind=AttributeKind.INPUT,
                unit="MWh",
                default="NaN",
                required=False,
                group=ParameterGroup.STORAGE,
            ),
            ParameterType(
                name="e",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="Stored energy",
                description="Energy level of store as calculated by the optimisation.",
                series_support=SeriesSupport.REQUIRED,
                is_output_field=True,
                kind=AttributeKind.VARIABLE,
                unit="MWh",
                default=0,
                required=False,
                default_rank=1,
                group=ParameterGroup.STORAGE,
                paired_input="e_set",
            ),
            ParameterType(
                name="standing_loss",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="Standing loss",
                description=(
                    "Losses per hour to energy level. A static scalar, or a "
                    "per-timestep series with one value per timestep."
                ),
                series_support=SeriesSupport.OPTIONAL,
                is_output_field=False,
                kind=AttributeKind.INPUT,
                unit="per unit",
                default=0,
                required=False,
                default_rank=10,
                group=ParameterGroup.STORAGE,
            ),
            ParameterType(
                name="mu_energy_balance",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="Mu Energy Balance",
                description=(
                    "Shadow price of storage consistency equations (i.e. water "
                    "values). On a network with stochastic scenarios, the shadow "
                    "price of each stochastic scenario is multiplied by the weight of "
                    "that stochastic scenario."
                ),
                series_support=SeriesSupport.REQUIRED,
                is_output_field=True,
                kind=AttributeKind.RESULT,
                unit="currency/MWh",
                required=False,
                group=ParameterGroup.STORAGE,
            ),
        ),
    ),
    ComponentType(
        name="Transformer",
        framework_name=FRAMEWORK_NAME,
        url_token="transformers",
        description="2-winding transformer.",  # noqa: E501
        display=ComponentTypeDisplay(
            glyph=TypeGlyph.TRANSFORMER,
            rank=40,
            visibility=TypeVisibility.WHEN_PRESENT,
            section=ComponentTypeSection(slug=TypeSection.BRANCHES, rank=20),
        ),
        parameter_types=(
            ParameterType(
                name="bus0",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.STRING,
                display_name="HV bus",
                description=(
                    "Name of origin bus (typically higher voltage) to which "
                    "transformer is attached."
                ),
                is_output_field=False,
                kind=AttributeKind.INPUT,
                required=True,
                references=FieldReference(
                    kind=ReferenceKind.COMPONENT,
                    component_types=("Bus",),
                    strength=ReferenceStrength.REQUIRED,
                ),
                default_rank=1,
                group=ParameterGroup.BASICS,
            ),
            ParameterType(
                name="bus1",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.STRING,
                display_name="LV bus",
                description=(
                    "Name of destination bus (typically lower voltage) to which "
                    "transformer is attached."
                ),
                is_output_field=False,
                kind=AttributeKind.INPUT,
                required=True,
                references=FieldReference(
                    kind=ReferenceKind.COMPONENT,
                    component_types=("Bus",),
                    strength=ReferenceStrength.REQUIRED,
                ),
                default_rank=2,
                group=ParameterGroup.BASICS,
            ),
            ParameterType(
                name="active",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.BOOL,
                display_name="Active",
                description="Whether to consider the component in optimisation or not",
                is_output_field=False,
                kind=AttributeKind.INPUT,
                default=True,
                required=False,
                group=ParameterGroup.BASICS,
            ),
            ParameterType(
                name="sub_network",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.STRING,
                display_name="Sub-network",
                description=(
                    "Name of connected sub-network to which transformer belongs, as "
                    "calculated by `n.determine_network_topology()`. Do not set by "
                    "hand."
                ),
                is_output_field=True,
                kind=AttributeKind.RESULT,
                required=False,
                group=ParameterGroup.BASICS,
            ),
            ParameterType(
                name="type",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.STRING,
                display_name="Transformer type",
                description=(
                    "Name of 2-winding transformer standard type. If this is not an "
                    'empty string "", the transformer type impedance parameters are '
                    "taken from the standard type along with `num_parallel`. This "
                    "will override any values set in `r`, `x`, `g`, `b`, `s_nom`, "
                    "`tap_ratio`, `tap_side` and `phase_shift`. If the string is "
                    "empty, values manually provided for `r`, `x`, etc. are taken."
                ),
                is_output_field=False,
                kind=AttributeKind.INPUT,
                required=False,
                references=FieldReference(
                    kind=ReferenceKind.COMPONENT,
                    component_types=("TransformerType",),
                    strength=ReferenceStrength.REQUIRED,
                    also_catalogue=True,
                ),
                default_rank=3,
                group=ParameterGroup.ELECTRICAL,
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
                is_output_field=False,
                kind=AttributeKind.INPUT,
                default="t",
                required=False,
                default_rank=4,
                group=ParameterGroup.ELECTRICAL,
            ),
            ParameterType(
                name="x",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="Reactance",
                description=(
                    "Series reactance (per unit, using `s_nom` as base power and "
                    "`v_nom` as base voltage); must be non-zero for AC branch in "
                    "linear power flow. Series impedance $z = r + jx$ must be "
                    "non-zero for the non-linear power flow. Ignored if type defined."
                ),
                is_output_field=False,
                kind=AttributeKind.INPUT,
                unit="per unit",
                default=0,
                required=False,
                default_rank=5,
                group=ParameterGroup.ELECTRICAL,
            ),
            ParameterType(
                name="x_pu",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="X Pu",
                description=(
                    "Per unit series reactance rescaled to a 1 MVA base power by "
                    "`n.calculate_dependent_values()` from `x` via `x_pu = x / "
                    "s_nom`."
                ),
                is_output_field=True,
                kind=AttributeKind.RESULT,
                unit="per unit",
                default=0,
                required=False,
                group=ParameterGroup.ELECTRICAL,
                paired_input="x",
            ),
            ParameterType(
                name="x_pu_eff",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="X Pu Eff",
                description=(
                    "Effective per unit series reactance for linear power flow, "
                    "calculated by `n.calculate_dependent_values()` from `x_pu` and "
                    "`tap_ratio` via `x_pu_eff = x_pu * tap_ratio`."
                ),
                is_output_field=True,
                kind=AttributeKind.RESULT,
                unit="per unit",
                default=0,
                required=False,
                group=ParameterGroup.ELECTRICAL,
                paired_input="x",
            ),
            ParameterType(
                name="r",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="Resistance",
                description=(
                    "Series resistance (per unit, using `s_nom` as base power and "
                    "`v_nom` as base voltage); must be non-zero for DC branch in "
                    "linear power flow. Series impedance $z = r + jx$ must be "
                    "non-zero for the non-linear power flow. Ignored if type defined."
                ),
                is_output_field=False,
                kind=AttributeKind.INPUT,
                unit="per unit",
                default=0,
                required=False,
                default_rank=6,
                group=ParameterGroup.ELECTRICAL,
            ),
            ParameterType(
                name="r_pu",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="R Pu",
                description=(
                    "Per unit series resistance rescaled to a 1 MVA base power by "
                    "`n.calculate_dependent_values()` from `r` via `r_pu = r / "
                    "s_nom`."
                ),
                is_output_field=True,
                kind=AttributeKind.RESULT,
                unit="per unit",
                default=0,
                required=False,
                group=ParameterGroup.ELECTRICAL,
                paired_input="r",
            ),
            ParameterType(
                name="r_pu_eff",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="R Pu Eff",
                description=(
                    "Effective per unit series resistance for linear power flow, "
                    "calculated by `n.calculate_dependent_values()` from `r_pu` and "
                    "`tap_ratio` via `r_pu_eff = r_pu * tap_ratio`."
                ),
                is_output_field=True,
                kind=AttributeKind.RESULT,
                unit="per unit",
                default=0,
                required=False,
                group=ParameterGroup.ELECTRICAL,
                paired_input="r",
            ),
            ParameterType(
                name="g",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="Shunt conductance",
                description=(
                    "Shunt conductivity (per unit, using `s_nom` as base power and "
                    "`v_nom` as base voltage). Ignored if type defined."
                ),
                is_output_field=False,
                kind=AttributeKind.INPUT,
                unit="per unit",
                default=0,
                required=False,
                group=ParameterGroup.ELECTRICAL,
            ),
            ParameterType(
                name="g_pu",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="G Pu",
                description=(
                    "Per unit shunt conductivity rescaled to a 1 MVA base power by "
                    "`n.calculate_dependent_values()` from `g` via `g_pu = g * "
                    "s_nom`."
                ),
                is_output_field=True,
                kind=AttributeKind.RESULT,
                unit="per unit",
                default=0,
                required=False,
                group=ParameterGroup.ELECTRICAL,
                paired_input="g",
            ),
            ParameterType(
                name="b",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="Shunt susceptance",
                description=(
                    "Shunt susceptance (per unit, using `s_nom` as base power and "
                    "`v_nom` as base voltage). Ignored if type defined."
                ),
                is_output_field=False,
                kind=AttributeKind.INPUT,
                unit="per unit",
                default=0,
                required=False,
                group=ParameterGroup.ELECTRICAL,
            ),
            ParameterType(
                name="b_pu",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="B Pu",
                description=(
                    "Per unit shunt susceptance rescaled to a 1 MVA base power by "
                    "`n.calculate_dependent_values()` from `b` via `b_pu = b * "
                    "s_nom`."
                ),
                is_output_field=True,
                kind=AttributeKind.RESULT,
                unit="per unit",
                default=0,
                required=False,
                group=ParameterGroup.ELECTRICAL,
                paired_input="b",
            ),
            ParameterType(
                name="num_parallel",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="Parallel circuits",
                description=(
                    "When `type` is set, this is the number of parallel transformers "
                    '(can also be fractional). If `type` is empty "" this value is '
                    "ignored."
                ),
                is_output_field=False,
                kind=AttributeKind.INPUT,
                default=1,
                required=False,
                group=ParameterGroup.ELECTRICAL,
            ),
            ParameterType(
                name="tap_ratio",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="Tap ratio",
                description=(
                    "Ratio of per unit voltages at each bus for tap changed. Ignored "
                    "if type defined."
                ),
                is_output_field=False,
                kind=AttributeKind.INPUT,
                unit="per unit",
                default=1,
                required=False,
                default_rank=10,
                group=ParameterGroup.ELECTRICAL,
            ),
            ParameterType(
                name="tap_side",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.INT,
                display_name="Tap side",
                description=(
                    "Defines if tap changer is modelled at the primary 0 side "
                    "(usually high-voltage) or the secondary 1 side (usually low "
                    "voltage) (must be 0 or 1, defaults to 0). Ignored if type "
                    "defined."
                ),
                is_output_field=False,
                kind=AttributeKind.INPUT,
                default=0,
                required=False,
                group=ParameterGroup.ELECTRICAL,
            ),
            ParameterType(
                name="tap_position",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.INT,
                display_name="Tap position",
                description=(
                    "If the transformer has a `type`, the absolute tap position on "
                    "the same scale as `tap_min`/`tap_neutral`/`tap_max`. The "
                    "off-nominal voltage ratio is computed from the offset to "
                    "`tap_neutral`, so the nominal ratio (`tap_ratio` = 1) is "
                    "obtained when `tap_position == tap_neutral`."
                ),
                is_output_field=False,
                kind=AttributeKind.INPUT,
                default=0,
                required=False,
                group=ParameterGroup.ELECTRICAL,
            ),
            ParameterType(
                name="phase_shift",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="Phase shift",
                description=(
                    "Voltage phase angle shift setpoint. Ignored if type defined. "
                    "Sign convention follows `pf`/`lpf`: the realised flow is P = "
                    "(theta0 - theta1 - phase_shift) / x, so the KVL cycle constraint "
                    "reads sum_l C_lk * (x_l * P_l + phase_shift_l) = 0 (in rad). "
                    "This is the negative of the angle convention in Verboomen 2008 "
                    "(= -alpha_Verboomen); do not flip the sign towards the paper or "
                    "LOPF will diverge from `pf`/`lpf` (issue #1220). When "
                    "`phase_shift_min < phase_shift_max` the shift becomes a "
                    "per-snapshot decision variable instead and `phase_shift` is "
                    "ignored. A static scalar, or a per-timestep series with one "
                    "value per timestep."
                ),
                series_support=SeriesSupport.OPTIONAL,
                is_output_field=False,
                kind=AttributeKind.INPUT,
                unit="degrees",
                default=0,
                required=False,
                default_rank=11,
                group=ParameterGroup.ELECTRICAL,
            ),
            ParameterType(
                name="phase_shift_opt",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="Optimised phase shift",
                description=(
                    "Realised per-snapshot voltage phase angle shift. Equals "
                    "`phase_shift` for fixed transformers; for optimised transformers "
                    "(`phase_shift_min < phase_shift_max`) it holds the value chosen "
                    "by `n.optimize()`."
                ),
                series_support=SeriesSupport.REQUIRED,
                is_output_field=True,
                kind=AttributeKind.RESULT,
                unit="degrees",
                default=0,
                required=False,
                group=ParameterGroup.ELECTRICAL,
                paired_input="phase_shift",
            ),
            ParameterType(
                name="phase_shift_min",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="Min phase shift",
                description=(
                    "Lower bound (degrees) for the per-snapshot phase shift. When "
                    "`phase_shift_min < phase_shift_max` the shift is optimised as a "
                    "decision variable bounded by `phase_shift_min`/`phase_shift_max` "
                    "(e.g. a phase-shifting transformer whose tap the TSO optimises); "
                    "otherwise the shift is fixed to `phase_shift`."
                ),
                is_output_field=False,
                kind=AttributeKind.INPUT,
                unit="degrees",
                default=0,
                required=False,
                group=ParameterGroup.ELECTRICAL,
            ),
            ParameterType(
                name="phase_shift_max",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="Max phase shift",
                description=(
                    "Upper bound (degrees) for the per-snapshot phase shift. See `phase_shift_min`."
                ),
                is_output_field=False,
                kind=AttributeKind.INPUT,
                unit="degrees",
                default=0,
                required=False,
                group=ParameterGroup.ELECTRICAL,
            ),
            ParameterType(
                name="v_ang_min",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="Min voltage angle",
                description=(
                    "Deprecated and ignored. `v_ang_max` applies symmetrically as an "
                    "absolute voltage angle difference limit."
                ),
                is_output_field=False,
                kind=AttributeKind.INPUT,
                unit="degrees",
                default="-Infinity",
                required=False,
                group=ParameterGroup.ELECTRICAL,
            ),
            ParameterType(
                name="v_ang_max",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="Max voltage angle",
                description=(
                    "Maximum magnitude of the voltage angle difference across the "
                    "transformer in degrees. Enforced in the optimisation as a "
                    "symmetric cap on the angle difference including the phase shift. "
                    "Ignored when inf."
                ),
                is_output_field=False,
                kind=AttributeKind.INPUT,
                unit="degrees",
                default="Infinity",
                required=False,
                group=ParameterGroup.ELECTRICAL,
            ),
            ParameterType(
                name="s_nom",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="Rating",
                description=(
                    "Limit of apparent power which can pass through branch in either "
                    "direction. Ignored if `s_nom_extendable=True`."
                ),
                is_output_field=False,
                kind=AttributeKind.VARIABLE,
                unit="MVA",
                default=0,
                required=False,
                default_rank=7,
                group=ParameterGroup.CAPACITY,
            ),
            ParameterType(
                name="s_nom_opt",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="Optimised rating",
                description="Optimised nominal capacity for apparent power.",
                is_output_field=True,
                kind=AttributeKind.RESULT,
                unit="MVA",
                default=0,
                required=False,
                default_rank=3,
                group=ParameterGroup.CAPACITY,
                paired_input="s_nom",
            ),
            ParameterType(
                name="s_nom_mod",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="Module size",
                description=(
                    "Modular unit size of transformer expansion of `s_nom`. "
                    "Introduces integer variables."
                ),
                is_output_field=False,
                kind=AttributeKind.INPUT,
                unit="MVA",
                default=0,
                required=False,
                group=ParameterGroup.CAPACITY,
            ),
            ParameterType(
                name="s_nom_extendable",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.BOOL,
                display_name="Extendable",
                description=("Switch to allow capacity `s_nom` to be extended in optimisation."),
                is_output_field=False,
                kind=AttributeKind.INPUT,
                default=False,
                required=False,
                default_rank=8,
                group=ParameterGroup.CAPACITY,
            ),
            ParameterType(
                name="s_nom_min",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="Min rating",
                description=("If `s_nom_extendable=True`, set the minimum value of `s_nom_opt`."),
                is_output_field=False,
                kind=AttributeKind.INPUT,
                unit="MVA",
                default=0,
                required=False,
                group=ParameterGroup.CAPACITY,
            ),
            ParameterType(
                name="s_nom_max",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="Max rating",
                description=("If `s_nom_extendable=True`, set the maximum value of `s_nom_opt`."),
                is_output_field=False,
                kind=AttributeKind.INPUT,
                unit="MVA",
                default="Infinity",
                required=False,
                group=ParameterGroup.CAPACITY,
            ),
            ParameterType(
                name="s_nom_set",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="Fixed rating",
                description=(
                    "If `s_nom` is extendable in optimization, set the value of `s_nom_opt`."
                ),
                is_output_field=False,
                kind=AttributeKind.INPUT,
                unit="MVA",
                required=False,
                group=ParameterGroup.CAPACITY,
            ),
            ParameterType(
                name="build_year",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.INT,
                display_name="Build year",
                description="Build year of transformer.",
                is_output_field=False,
                kind=AttributeKind.INPUT,
                unit="year",
                default=0,
                required=False,
                group=ParameterGroup.CAPACITY,
            ),
            ParameterType(
                name="lifetime",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="Lifetime",
                description="Lifetime of transformer.",
                is_output_field=False,
                kind=AttributeKind.INPUT,
                unit="years",
                default="Infinity",
                required=False,
                group=ParameterGroup.CAPACITY,
            ),
            ParameterType(
                name="capital_cost",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="Capital cost",
                description=(
                    "Fixed period costs of extending `s_nom` by 1 MVA (e.g. "
                    "annuitized investment costs). Used directly unless "
                    "`overnight_cost` is specified."
                ),
                is_output_field=False,
                kind=AttributeKind.INPUT,
                unit="currency/MVA",
                default=0,
                required=False,
                curve=CurveSupport(x="s_nom"),
                default_rank=9,
                group=ParameterGroup.COSTS,
            ),
            ParameterType(
                name="overnight_cost",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="Overnight cost",
                description=(
                    "Overnight (upfront) investment cost per MVA. If specified, PyPSA "
                    "calculates annuity using `discount_rate` and `lifetime`. Takes "
                    "precedence over `capital_cost`."
                ),
                is_output_field=False,
                kind=AttributeKind.INPUT,
                unit="currency/MVA",
                default="NaN",
                required=False,
                group=ParameterGroup.COSTS,
            ),
            ParameterType(
                name="discount_rate",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="Discount rate",
                description=(
                    "Discount rate for annuity calculation when using "
                    "`overnight_cost`. Supports 0% rate (simple depreciation)."
                ),
                is_output_field=False,
                kind=AttributeKind.INPUT,
                unit="per unit",
                default="NaN",
                required=False,
                group=ParameterGroup.COSTS,
            ),
            ParameterType(
                name="fom_cost",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="Fixed O&M cost",
                description=(
                    "Fixed period operation and maintenance costs, added to "
                    "annuitized investment cost."
                ),
                is_output_field=False,
                kind=AttributeKind.INPUT,
                unit="currency/MVA",
                default=0,
                required=False,
                group=ParameterGroup.COSTS,
            ),
            ParameterType(
                name="s_max_pu",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="Max loading",
                description=(
                    "The maximum allowed absolute flow per unit of `s_nom` for the "
                    "oprimisation. A static scalar, or a per-timestep series with one "
                    "value per timestep."
                ),
                series_support=SeriesSupport.OPTIONAL,
                is_output_field=False,
                kind=AttributeKind.INPUT,
                unit="per unit",
                default=1,
                required=False,
                group=ParameterGroup.OPERATION,
            ),
            ParameterType(
                name="mu_lower",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="Mu Lower",
                description=(
                    "Shadow price of lower `s_nom` limit. Always non-negative. On a "
                    "network with stochastic scenarios, the shadow price of each "
                    "stochastic scenario is multiplied by the weight of that "
                    "stochastic scenario."
                ),
                series_support=SeriesSupport.REQUIRED,
                is_output_field=True,
                kind=AttributeKind.RESULT,
                unit="currency/MVA",
                default=0,
                required=False,
                group=ParameterGroup.OPERATION,
                paired_input="s_max_pu",
            ),
            ParameterType(
                name="mu_upper",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="Mu Upper",
                description=(
                    "Shadow price of upper `s_nom` limit. Always non-negative. On a "
                    "network with stochastic scenarios, the shadow price of each "
                    "stochastic scenario is multiplied by the weight of that "
                    "stochastic scenario."
                ),
                series_support=SeriesSupport.REQUIRED,
                is_output_field=True,
                kind=AttributeKind.RESULT,
                unit="currency/MVA",
                default=0,
                required=False,
                group=ParameterGroup.OPERATION,
                paired_input="s_max_pu",
            ),
            ParameterType(
                name="p0",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="Active power at bus 0",
                description=(
                    "Active power at `bus0` (positive if branch is withdrawing power from `bus0`)."
                ),
                series_support=SeriesSupport.REQUIRED,
                is_output_field=True,
                kind=AttributeKind.VARIABLE,
                unit="MW",
                default=0,
                required=False,
                default_rank=1,
                group=ParameterGroup.RESULTS,
            ),
            ParameterType(
                name="q0",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="Reactive power at bus 0",
                description=(
                    "Reactive power at `bus0` (positive if branch is withdrawing "
                    "power from `bus0`)."
                ),
                series_support=SeriesSupport.REQUIRED,
                is_output_field=True,
                kind=AttributeKind.RESULT,
                unit="MVar",
                default=0,
                required=False,
                group=ParameterGroup.RESULTS,
            ),
            ParameterType(
                name="p1",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="Active power at bus 1",
                description=(
                    "Active power at `bus1` (positive if branch is withdrawing power from `bus1`)."
                ),
                series_support=SeriesSupport.REQUIRED,
                is_output_field=True,
                kind=AttributeKind.VARIABLE,
                unit="MW",
                default=0,
                required=False,
                default_rank=2,
                group=ParameterGroup.RESULTS,
            ),
            ParameterType(
                name="q1",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="Reactive power at bus 1",
                description=(
                    "Reactive power at `bus1` (positive if branch is withdrawing "
                    "power from `bus1`)."
                ),
                series_support=SeriesSupport.REQUIRED,
                is_output_field=True,
                kind=AttributeKind.RESULT,
                unit="MVar",
                default=0,
                required=False,
                group=ParameterGroup.RESULTS,
            ),
        ),
    ),
    ComponentType(
        name="TransformerType",
        framework_name=FRAMEWORK_NAME,
        url_token="transformer_types",
        description="Standard 2-winding transformer types.",  # noqa: E501
        display=ComponentTypeDisplay(
            glyph=TypeGlyph.STANDARD_TYPE,
            rank=150,
            visibility=TypeVisibility.ON_EXPAND,
            section=ComponentTypeSection(slug=TypeSection.BRANCHES, rank=20),
            parent="transformers",
        ),
        parameter_types=(
            ParameterType(
                name="references",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.STRING,
                display_name="References",
                description="References for electrical parameters",
                is_output_field=False,
                kind=AttributeKind.INPUT,
                required=False,
                group=ParameterGroup.BASICS,
            ),
            ParameterType(
                name="f_nom",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="Nominal frequency",
                description="Nominal frequency",
                is_output_field=False,
                kind=AttributeKind.INPUT,
                unit="Hz",
                default=50.0,
                required=False,
                default_rank=8,
                group=ParameterGroup.ELECTRICAL,
            ),
            ParameterType(
                name="v_nom_0",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="HV nominal voltage",
                description="Nominal voltage on high voltage side",
                is_output_field=False,
                kind=AttributeKind.INPUT,
                unit="kV",
                default=0.0,
                required=False,
                default_rank=2,
                group=ParameterGroup.ELECTRICAL,
            ),
            ParameterType(
                name="v_nom_1",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="LV nominal voltage",
                description="Nominal voltage on low voltage side",
                is_output_field=False,
                kind=AttributeKind.INPUT,
                unit="kV",
                default=0.0,
                required=False,
                default_rank=3,
                group=ParameterGroup.ELECTRICAL,
            ),
            ParameterType(
                name="vsc",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="Short-circuit voltage",
                description="Short circuit voltage",
                is_output_field=False,
                kind=AttributeKind.INPUT,
                unit="Percent",
                default=0.0,
                required=False,
                default_rank=4,
                group=ParameterGroup.ELECTRICAL,
            ),
            ParameterType(
                name="vscr",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="Short-circuit resistive voltage",
                description="Real part of short circuit voltage",
                is_output_field=False,
                kind=AttributeKind.INPUT,
                unit="Percent",
                default=0.0,
                required=False,
                default_rank=5,
                group=ParameterGroup.ELECTRICAL,
            ),
            ParameterType(
                name="pfe",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="Iron losses",
                description="No load (open circuit) iron losses",
                is_output_field=False,
                kind=AttributeKind.INPUT,
                unit="kW",
                default=0.0,
                required=False,
                default_rank=6,
                group=ParameterGroup.ELECTRICAL,
            ),
            ParameterType(
                name="i0",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="No-load current",
                description="No load (open circuit) current",
                is_output_field=False,
                kind=AttributeKind.INPUT,
                unit="Percent",
                default=0.0,
                required=False,
                default_rank=7,
                group=ParameterGroup.ELECTRICAL,
            ),
            ParameterType(
                name="phase_shift",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="Phase shift",
                description="Phase shift angle",
                is_output_field=False,
                kind=AttributeKind.INPUT,
                unit="degrees",
                default=0.0,
                required=False,
                default_rank=9,
                group=ParameterGroup.ELECTRICAL,
            ),
            ParameterType(
                name="tap_side",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.INT,
                display_name="Tap side",
                description=(
                    "Defines if tap changer is modelled at the primary 0 side "
                    "(usually high-voltage) or the secondary 1 side (usually low "
                    "voltage) (must be 0 or 1, defaults to 0)"
                ),
                is_output_field=False,
                kind=AttributeKind.INPUT,
                default=0,
                required=False,
                group=ParameterGroup.ELECTRICAL,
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
                is_output_field=False,
                kind=AttributeKind.INPUT,
                default=0,
                required=False,
                group=ParameterGroup.ELECTRICAL,
            ),
            ParameterType(
                name="tap_min",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.INT,
                display_name="Tap Min",
                description="Minimum tap position",
                is_output_field=False,
                kind=AttributeKind.INPUT,
                default=0,
                required=False,
                group=ParameterGroup.ELECTRICAL,
            ),
            ParameterType(
                name="tap_max",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.INT,
                display_name="Tap Max",
                description="Maximum tap position",
                is_output_field=False,
                kind=AttributeKind.INPUT,
                default=0,
                required=False,
                group=ParameterGroup.ELECTRICAL,
            ),
            ParameterType(
                name="tap_step",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="Tap Step",
                description="Tap step size in percentage of voltage change",
                is_output_field=False,
                kind=AttributeKind.INPUT,
                unit="Percent",
                default=0.0,
                required=False,
                group=ParameterGroup.ELECTRICAL,
            ),
            ParameterType(
                name="s_nom",
                framework_name=FRAMEWORK_NAME,
                value_type=ValueType.FLOAT,
                display_name="Rating",
                description="Rated apparent power",
                is_output_field=False,
                kind=AttributeKind.INPUT,
                unit="MVA",
                default=0.0,
                required=False,
                default_rank=1,
                group=ParameterGroup.CAPACITY,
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
