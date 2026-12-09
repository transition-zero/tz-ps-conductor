from __future__ import annotations

from tz_ps_models import Aggregate, PanelQuery, ViewPreset

_TIME = "time"
_CARRIER = "carrier"
_COMPONENT = "component"
_EMISSIONS = (
    "where(Generator.efficiency > 0, "
    "supply(Generator) / Generator.efficiency * Generator.carrier.co2_emissions)"
)
# Leaves out a generator whose availability never changes, as a thermal plant's.
_VARIES = "max(Generator.p_max_pu, over=time) > min(Generator.p_max_pu, over=time)"
_AVAILABLE = "sum(Generator.p_max_pu * Generator.p_nom_opt, over=time)"
# The curtailment built-in, as PyPSA's, also counts a thermal plant's unused capacity.
_CURTAILED = f"where({_VARIES}, curtailment(Generator))"


def _build_preset(
    preset_id: str,
    title: str,
    component_type: str,
    expression: str,
    *group_by: str,
    aggregate: Aggregate = Aggregate.SUM,
) -> ViewPreset:
    return ViewPreset(
        id=preset_id,
        title=title,
        query=PanelQuery(
            component_type=component_type,
            expression=expression,
            group_by=list(group_by),
            aggregate=aggregate,
        ),
    )


def _build_table(
    preset_id: str,
    title: str,
    component_type: str,
    expressions: list[str],
    aggregate: Aggregate = Aggregate.SUM,
) -> ViewPreset:
    return ViewPreset(
        id=preset_id,
        title=title,
        query=PanelQuery(
            component_type=component_type,
            expressions=expressions,
            group_by=[_CARRIER],
            aggregate=aggregate,
        ),
    )


VIEW_PRESETS = (
    _build_preset(
        "dispatch",
        "Dispatch over time by carrier",
        "Generator",
        "Generator.p",
        _TIME,
        _CARRIER,
    ),
    _build_preset(
        "generation-share",
        "Generation share by carrier",
        "Generator",
        "supply(Generator)",
        _CARRIER,
    ),
    _build_preset(
        "nodal-prices",
        "Nodal prices over time by bus",
        "Bus",
        "Bus.marginal_price",
        _TIME,
        _COMPONENT,
        aggregate=Aggregate.MEAN,
    ),
    _build_preset(
        "state-of-charge",
        "Storage state of charge over time",
        "StorageUnit",
        "StorageUnit.state_of_charge",
        _TIME,
    ),
    _build_preset(
        "curtailment",
        "Curtailment by carrier",
        "Generator",
        _CURTAILED,
        _CARRIER,
    ),
    _build_preset("emissions", "Emissions by carrier", "Generator", _EMISSIONS, _CARRIER),
    _build_preset(
        "line-loading",
        "Line loading",
        "Line",
        "where(Line.s_nom_opt > 0, max(abs(Line.p0), over=time) / Line.s_nom_opt)",
        _COMPONENT,
    ),
    _build_preset(
        "investment-cost",
        "Investment cost by carrier",
        "Generator",
        "capex(Generator)",
        _CARRIER,
    ),
    _build_preset(
        "operating-cost",
        "Operating cost by carrier",
        "Generator",
        "opex(Generator)",
        _CARRIER,
    ),
    _build_preset(
        "installed-capacity",
        "Installed capacity by carrier",
        "Generator",
        "Generator.p_nom",
        _CARRIER,
    ),
    _build_preset(
        "capacity-by-bus",
        "Installed capacity by bus, coloured by carrier",
        "Generator",
        "Generator.p_nom",
        "bus",
        _CARRIER,
    ),
    _build_preset("demand", "Demand over time", "Load", "Load.p_set", _TIME),
    _build_preset(
        "availability",
        "Availability over time by carrier",
        "Generator",
        "Generator.p_max_pu",
        _TIME,
        _CARRIER,
        aggregate=Aggregate.MEAN,
    ),
    _build_preset(
        "line-capacity",
        "Line capacity, coloured by type",
        "Line",
        "Line.s_nom",
        _COMPONENT,
        "type",
    ),
    _build_preset("link-capacity", "Link capacity", "Link", "Link.p_nom", _COMPONENT),
    _build_preset(
        "storage-dispatch",
        "Storage dispatch over time by carrier",
        "StorageUnit",
        "StorageUnit.p",
        _TIME,
        _CARRIER,
    ),
    _build_preset(
        "storage-power",
        "Storage power by carrier",
        "StorageUnit",
        "StorageUnit.p_nom",
        _CARRIER,
    ),
    _build_preset(
        "storage-energy",
        "Storage energy by carrier",
        "StorageUnit",
        "StorageUnit.p_nom * StorageUnit.max_hours",
        _CARRIER,
    ),
    _build_preset(
        "marginal-cost",
        "Marginal cost by carrier",
        "Generator",
        "Generator.marginal_cost",
        _CARRIER,
        aggregate=Aggregate.MEAN,
    ),
    _build_preset(
        "capital-cost",
        "Capital cost by carrier",
        "Generator",
        "Generator.capital_cost",
        _CARRIER,
        aggregate=Aggregate.MEAN,
    ),
    _build_preset(
        "input-investment-cost",
        "Planned investment cost by carrier",
        "Generator",
        "Generator.capital_cost * Generator.p_nom",
        _CARRIER,
    ),
    # Kept over time, so a metric's trend can draw them; the aggregate makes one number.
    _build_preset("co2", "CO₂", "Generator", _EMISSIONS),
    _build_preset("total-curtailment", "Total curtailment", "Generator", _CURTAILED),
    _build_preset(
        "peak-line-loading",
        "Peak line loading",
        "Line",
        # Collapsed here: left over time, the query would take the mean over time, not the peak.
        "100 * max(where(Line.s_nom_opt > 0, abs(Line.p0) / Line.s_nom_opt))",
    ),
    _build_preset("total-capacity", "Installed capacity", "Generator", "sum(Generator.p_nom)"),
    _build_preset(
        "total-optimal-capacity",
        "Optimal capacity",
        "Generator",
        "sum(Generator.p_nom_opt)",
    ),
    _build_preset(
        "total-storage-energy",
        "Storage energy",
        "StorageUnit",
        "sum(StorageUnit.p_nom * StorageUnit.max_hours)",
    ),
    _build_preset("total-line-capacity", "Total line capacity", "Line", "sum(Line.s_nom)"),
    _build_preset("peak-demand", "Peak demand", "Load", "max(sum(Load.p_set, over=components))"),
    _build_preset(
        "generation-by-bus",
        "Generation by bus and carrier",
        "Generator",
        "Generator.p",
        _TIME,
        _CARRIER,
        "bus",
    ),
    _build_preset("demand-by-bus", "Demand by bus over time", "Load", "Load.p_set", _TIME, "bus"),
    _build_preset(
        "capture-price",
        "Uncurtailed capture price by bus and carrier",
        "Generator",
        f"where({_VARIES}, where({_AVAILABLE} > 0, sum(Generator.bus.marginal_price"
        f" * Generator.p_max_pu * Generator.p_nom_opt, over=time) / {_AVAILABLE}))",
        "bus",
        _CARRIER,
        aggregate=Aggregate.MEAN,
    ),
    _build_preset(
        "curtailment-by-bus",
        "Average curtailment by bus",
        "Generator",
        f"mean(where({_VARIES}, Generator.p_max_pu * Generator.p_nom_opt - Generator.p),"
        " over=time)",
        "bus",
        _CARRIER,
    ),
    _build_preset(
        "line-energy-flow", "Energy flow per line", "Line", "sum(Line.p0, over=time)", _COMPONENT
    ),
    _build_preset(
        "link-energy-flow", "Energy flow per link", "Link", "sum(Link.p0, over=time)", _COMPONENT
    ),
    _build_preset("line-flows", "Line flows over time", "Line", "Line.p0", _TIME, _COMPONENT),
    _build_preset(
        "price-spread-by-bus",
        "Price spread by bus",
        "Bus",
        "max(Bus.marginal_price, over=time) - min(Bus.marginal_price, over=time)",
        _COMPONENT,
        aggregate=Aggregate.MEAN,
    ),
    _build_table(
        "generator-assumptions",
        "Generator assumptions by carrier",
        "Generator",
        ["Generator.marginal_cost", "Generator.capital_cost", "Generator.efficiency"],
        aggregate=Aggregate.MEAN,
    ),
    _build_table(
        "storage-by-carrier",
        "Storage by carrier",
        "StorageUnit",
        ["StorageUnit.p_nom", "StorageUnit.p_nom * StorageUnit.max_hours"],
    ),
    _build_table(
        "generation-by-carrier",
        "Generation by carrier",
        "Generator",
        [
            "installed_capacity(Generator)",
            "optimal_capacity(Generator)",
            "supply(Generator)",
            _CURTAILED,
        ],
    ),
    _build_table(
        "cost-by-carrier",
        "Cost by carrier",
        "Generator",
        [
            "capex(Generator)",
            "opex(Generator)",
            # Summed over time first: capex holds no time, so `+` would repeat it at each step.
            "capex(Generator) + sum(opex(Generator), over=time)",
        ],
    ),
)
