from __future__ import annotations

from tz_ps_models import (
    OBJECTIVE_PANEL,
    Aggregate,
    ChartAggregate,
    ChartPanel,
    ChartPanelContent,
    ChartResolution,
    ChartType,
    ChartXLimit,
    Formula,
    FormulaSource,
    MetricPanel,
    Panel,
    ViewPreset,
    build_default_views,
    build_panel,
)

_TIME = "time"
_CARRIER = "carrier"
_COMPONENT = "component"
_EMISSIONS = (
    "where(Generator.efficiency > 0, "
    "supply(Generator) / Generator.efficiency * Generator.carrier.co2_emissions)"
)


def _build_attribute_formula(expression: str) -> Formula:
    return Formula(
        id=f"attribute:{expression}",
        name=expression.rsplit(".", maxsplit=1)[-1],
        expression=expression,
        unit=None,
    )


def _build_measure_formula(name: str) -> Formula:
    expression = f"{name}(Generator)"
    return Formula(id=f"measure:{expression}", name=name, expression=expression, unit=None)


def _build_preset(
    preset_id: str,
    title: str,
    component_type: str,
    value: Formula,
    x: str,
    chart_type: ChartType,
    *,
    result: bool,
    colour: str | None = None,
    aggregate: ChartAggregate = ChartAggregate.SUM,
    resolution: ChartResolution = ChartResolution.AS_MODELLED,
) -> ViewPreset:
    """A chart over time takes the full width, and any other half of it."""
    over_time = x == _TIME
    return ViewPreset(
        id=preset_id,
        title=title,
        panel=ChartPanelContent(
            kind="chart",
            cols=12 if over_time else 6,
            rows=9 if over_time else 7,
            preset=preset_id,
            result=result,
            component_type=component_type,
            value=value,
            x=x,
            colour=colour,
            facet=None,
            aggregate=aggregate,
            resolution=resolution,
            type=chart_type,
            x_limit=ChartXLimit.LARGEST,
            filter=None,
        ),
    )


PANEL_PRESETS = (
    _build_preset(
        "dispatch",
        "Dispatch over time by carrier",
        "Generator",
        _build_attribute_formula("Generator.p"),
        _TIME,
        ChartType.STACKED_COLUMN,
        result=True,
        colour=_CARRIER,
    ),
    _build_preset(
        "generation-share",
        "Generation share by carrier",
        "Generator",
        _build_measure_formula("supply"),
        _CARRIER,
        ChartType.PIE,
        result=True,
    ),
    _build_preset(
        "nodal-prices",
        "Nodal prices over time by bus",
        "Bus",
        _build_attribute_formula("Bus.marginal_price"),
        _TIME,
        ChartType.LINE,
        result=True,
        colour=_COMPONENT,
        aggregate=ChartAggregate.MEAN,
    ),
    _build_preset(
        "state-of-charge",
        "Storage state of charge over time",
        "StorageUnit",
        _build_attribute_formula("StorageUnit.state_of_charge"),
        _TIME,
        ChartType.LINE,
        result=True,
    ),
    _build_preset(
        "curtailment",
        "Curtailment by carrier",
        "Generator",
        _build_measure_formula("curtailment"),
        _CARRIER,
        ChartType.COLUMN,
        result=True,
    ),
    _build_preset(
        "emissions",
        "Emissions by carrier",
        "Generator",
        Formula(id="calculated:emissions", name="Emissions", expression=_EMISSIONS, unit="t"),
        _CARRIER,
        ChartType.COLUMN,
        result=True,
    ),
    _build_preset(
        "line-loading",
        "Line loading",
        "Line",
        Formula(
            id="calculated:line-loading",
            name="Line loading",
            expression="where(Line.s_nom_opt > 0, max(abs(Line.p0), over=time) / Line.s_nom_opt)",
            unit=None,
        ),
        _COMPONENT,
        ChartType.BAR,
        result=True,
    ),
    _build_preset(
        "investment-cost",
        "Investment cost by carrier",
        "Generator",
        _build_measure_formula("capex"),
        _CARRIER,
        ChartType.COLUMN,
        result=True,
    ),
    _build_preset(
        "operating-cost",
        "Operating cost by carrier",
        "Generator",
        _build_measure_formula("opex"),
        _CARRIER,
        ChartType.COLUMN,
        result=True,
    ),
    _build_preset(
        "installed-capacity",
        "Installed capacity by carrier",
        "Generator",
        _build_attribute_formula("Generator.p_nom"),
        _CARRIER,
        ChartType.COLUMN,
        result=False,
    ),
    _build_preset(
        "capacity-by-bus",
        "Capacity by bus, coloured by carrier",
        "Generator",
        _build_attribute_formula("Generator.p_nom"),
        "bus",
        ChartType.STACKED_COLUMN,
        result=False,
        colour=_CARRIER,
    ),
    _build_preset(
        "demand",
        "Demand over time",
        "Load",
        _build_attribute_formula("Load.p_set"),
        _TIME,
        ChartType.LINE,
        result=False,
    ),
    _build_preset(
        "availability",
        "Availability over time by carrier",
        "Generator",
        _build_attribute_formula("Generator.p_max_pu"),
        _TIME,
        ChartType.LINE,
        result=False,
        colour=_CARRIER,
        aggregate=ChartAggregate.MEAN,
        resolution=ChartResolution.DAILY,
    ),
    _build_preset(
        "line-capacity",
        "Line capacity",
        "Line",
        _build_attribute_formula("Line.s_nom"),
        _COMPONENT,
        ChartType.BAR,
        result=False,
    ),
    _build_preset(
        "link-capacity",
        "Link capacity",
        "Link",
        _build_attribute_formula("Link.p_nom"),
        _COMPONENT,
        ChartType.BAR,
        result=False,
    ),
    _build_preset(
        "storage-power",
        "Storage power by carrier",
        "StorageUnit",
        _build_attribute_formula("StorageUnit.p_nom"),
        _CARRIER,
        ChartType.COLUMN,
        result=False,
    ),
    _build_preset(
        "storage-energy",
        "Storage energy by carrier",
        "StorageUnit",
        Formula(
            id="calculated:storage-energy",
            name="Energy capacity",
            expression="StorageUnit.p_nom * StorageUnit.max_hours",
            unit="MWh",
        ),
        _CARRIER,
        ChartType.COLUMN,
        result=False,
    ),
    _build_preset(
        "marginal-cost",
        "Marginal cost by carrier",
        "Generator",
        _build_attribute_formula("Generator.marginal_cost"),
        _CARRIER,
        ChartType.COLUMN,
        result=False,
        aggregate=ChartAggregate.MEAN,
    ),
    _build_preset(
        "capital-cost",
        "Capital cost by carrier",
        "Generator",
        _build_attribute_formula("Generator.capital_cost"),
        _CARRIER,
        ChartType.COLUMN,
        result=False,
        aggregate=ChartAggregate.MEAN,
    ),
)


def _build_formula_panel(panel_id: str, component_type: str, value: Formula) -> MetricPanel:
    return MetricPanel(
        id=panel_id,
        kind="metric",
        cols=3,
        rows=2,
        label=value.name,
        source=FormulaSource(
            kind="formula",
            component_type=component_type,
            value=value,
            aggregate=Aggregate.SUM,
            filter=None,
        ),
        trend=False,
    )


_DEFAULT_METRICS: tuple[Panel, ...] = (
    OBJECTIVE_PANEL,
    _build_formula_panel(
        "co2",
        "Generator",
        Formula(
            id="calculated:total-emissions",
            name="CO₂",
            expression=f"sum({_EMISSIONS})",
            unit="t",
        ),
    ),
    _build_formula_panel(
        "total-curtailment",
        "Generator",
        Formula(
            id="calculated:total-curtailment",
            name="Total curtailment",
            expression="sum(curtailment(Generator))",
            unit="MWh",
        ),
    ),
    _build_formula_panel(
        "peak-line-loading",
        "Line",
        Formula(
            id="calculated:peak-line-loading",
            name="Peak line loading",
            # A share of the optimised capacity, shown as a percentage.
            expression="100 * max(where(Line.s_nom_opt > 0, abs(Line.p0) / Line.s_nom_opt))",
            unit="%",
        ),
    ),
)

_PRESET_PANELS = tuple(build_panel(preset.id, preset.panel) for preset in PANEL_PRESETS)

DEFAULT_VIEWS = build_default_views(
    tuple(panel for panel in _PRESET_PANELS if isinstance(panel, ChartPanel) and not panel.result),
    (
        *_DEFAULT_METRICS,
        *(panel for panel in _PRESET_PANELS if isinstance(panel, ChartPanel) and panel.result),
    ),
)
