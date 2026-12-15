from __future__ import annotations

from tz_ps_pypsa import PyPSAFramework

_EMISSIONS = (
    "where(Generator.efficiency > 0, "
    "supply(Generator) / Generator.efficiency * Generator.carrier.co2_emissions)"
)
_VARIES = "max(Generator.p_max_pu, over=time) > min(Generator.p_max_pu, over=time)"
_AVAILABLE = "sum(Generator.p_max_pu * Generator.p_nom_opt, over=time)"
_CURTAILED = f"where({_VARIES}, curtailment(Generator))"

# id, title, component type, expression, group_by, aggregate
_PRESETS = [
    (
        "dispatch",
        "Dispatch over time by carrier",
        "Generator",
        "Generator.p",
        ["time", "carrier"],
        "sum",
    ),
    (
        "generation-share",
        "Generation share by carrier",
        "Generator",
        "supply(Generator)",
        ["carrier"],
        "sum",
    ),
    (
        "nodal-prices",
        "Nodal prices over time by bus",
        "Bus",
        "Bus.marginal_price",
        ["time", "component"],
        "mean",
    ),
    (
        "state-of-charge",
        "Storage state of charge over time",
        "StorageUnit",
        "StorageUnit.state_of_charge",
        ["time"],
        "sum",
    ),
    (
        "curtailment",
        "Curtailment by carrier",
        "Generator",
        _CURTAILED,
        ["carrier"],
        "sum",
    ),
    ("emissions", "Emissions by carrier", "Generator", _EMISSIONS, ["carrier"], "sum"),
    (
        "line-loading",
        "Line loading",
        "Line",
        "where(Line.s_nom_opt > 0, max(abs(Line.p0), over=time) / Line.s_nom_opt)",
        ["component"],
        "sum",
    ),
    (
        "investment-cost",
        "Investment cost by carrier",
        "Generator",
        "capex(Generator)",
        ["carrier"],
        "sum",
    ),
    (
        "operating-cost",
        "Operating cost by carrier",
        "Generator",
        "opex(Generator)",
        ["carrier"],
        "sum",
    ),
    (
        "installed-capacity",
        "Installed capacity by carrier",
        "Generator",
        "Generator.p_nom",
        ["carrier"],
        "sum",
    ),
    (
        "capacity-by-bus",
        "Installed capacity by bus, coloured by carrier",
        "Generator",
        "Generator.p_nom",
        ["bus", "carrier"],
        "sum",
    ),
    ("demand", "Demand over time", "Load", "Load.p_set", ["time"], "sum"),
    (
        "availability",
        "Availability over time by carrier",
        "Generator",
        "Generator.p_max_pu",
        ["time", "carrier"],
        "mean",
    ),
    (
        "line-capacity",
        "Line capacity, coloured by type",
        "Line",
        "Line.s_nom",
        ["component", "type"],
        "sum",
    ),
    ("link-capacity", "Link capacity", "Link", "Link.p_nom", ["component"], "sum"),
    (
        "storage-dispatch",
        "Storage dispatch over time by carrier",
        "StorageUnit",
        "StorageUnit.p",
        ["time", "carrier"],
        "sum",
    ),
    (
        "storage-power",
        "Storage power by carrier",
        "StorageUnit",
        "StorageUnit.p_nom",
        ["carrier"],
        "sum",
    ),
    (
        "storage-energy",
        "Storage energy by carrier",
        "StorageUnit",
        "StorageUnit.p_nom * StorageUnit.max_hours",
        ["carrier"],
        "sum",
    ),
    (
        "marginal-cost",
        "Marginal cost by carrier",
        "Generator",
        "Generator.marginal_cost",
        ["carrier"],
        "mean",
    ),
    (
        "capital-cost",
        "Capital cost by carrier",
        "Generator",
        "Generator.capital_cost",
        ["carrier"],
        "mean",
    ),
    (
        "input-investment-cost",
        "Planned investment cost by carrier",
        "Generator",
        "Generator.capital_cost * Generator.p_nom",
        ["carrier"],
        "sum",
    ),
    ("co2", "CO₂", "Generator", _EMISSIONS, [], "sum"),
    ("total-curtailment", "Total curtailment", "Generator", _CURTAILED, [], "sum"),
    (
        "peak-line-loading",
        "Peak line loading",
        "Line",
        "100 * max(where(Line.s_nom_opt > 0, abs(Line.p0) / Line.s_nom_opt))",
        [],
        "sum",
    ),
    ("total-capacity", "Installed capacity", "Generator", "sum(Generator.p_nom)", [], "sum"),
    (
        "total-optimal-capacity",
        "Optimal capacity",
        "Generator",
        "sum(Generator.p_nom_opt)",
        [],
        "sum",
    ),
    (
        "total-storage-energy",
        "Storage energy",
        "StorageUnit",
        "sum(StorageUnit.p_nom * StorageUnit.max_hours)",
        [],
        "sum",
    ),
    ("total-line-capacity", "Total line capacity", "Line", "sum(Line.s_nom)", [], "sum"),
    (
        "peak-demand",
        "Peak demand",
        "Load",
        "max(sum(Load.p_set, over=components))",
        [],
        "sum",
    ),
    (
        "generation-by-bus",
        "Generation by bus and carrier",
        "Generator",
        "Generator.p",
        ["time", "carrier", "bus"],
        "sum",
    ),
    ("demand-by-bus", "Demand by bus over time", "Load", "Load.p_set", ["time", "bus"], "sum"),
    (
        "capture-price",
        "Uncurtailed capture price by bus and carrier",
        "Generator",
        f"where({_VARIES}, where({_AVAILABLE} > 0, sum(Generator.bus.marginal_price"
        f" * Generator.p_max_pu * Generator.p_nom_opt, over=time) / {_AVAILABLE}))",
        ["bus", "carrier"],
        "mean",
    ),
    (
        "curtailment-by-bus",
        "Average curtailment by bus",
        "Generator",
        f"mean(where({_VARIES}, Generator.p_max_pu * Generator.p_nom_opt - Generator.p),"
        " over=time)",
        ["bus", "carrier"],
        "sum",
    ),
    (
        "line-energy-flow",
        "Energy flow per line",
        "Line",
        "sum(Line.p0, over=time)",
        ["component"],
        "sum",
    ),
    (
        "link-energy-flow",
        "Energy flow per link",
        "Link",
        "sum(Link.p0, over=time)",
        ["component"],
        "sum",
    ),
    ("line-flows", "Line flows over time", "Line", "Line.p0", ["time", "component"], "sum"),
    (
        "price-spread-by-bus",
        "Price spread by bus",
        "Bus",
        "max(Bus.marginal_price, over=time) - min(Bus.marginal_price, over=time)",
        ["component"],
        "mean",
    ),
]

# id, title, component type, expressions, aggregate; each grouped by carrier
_TABLES = [
    (
        "generator-assumptions",
        "Generator assumptions by carrier",
        "Generator",
        ["Generator.marginal_cost", "Generator.capital_cost", "Generator.efficiency"],
        "mean",
    ),
    (
        "storage-by-carrier",
        "Storage by carrier",
        "StorageUnit",
        ["StorageUnit.p_nom", "StorageUnit.p_nom * StorageUnit.max_hours"],
        "sum",
    ),
    (
        "generation-by-carrier",
        "Generation by carrier",
        "Generator",
        [
            "installed_capacity(Generator)",
            "optimal_capacity(Generator)",
            "supply(Generator)",
            _CURTAILED,
        ],
        "sum",
    ),
    (
        "cost-by-carrier",
        "Cost by carrier",
        "Generator",
        [
            "capex(Generator)",
            "opex(Generator)",
            "capex(Generator) + sum(opex(Generator), over=time)",
        ],
        "sum",
    ),
]


def test_the_presets_are_the_charts_metrics_and_tables_that_were_drawn_query_for_query() -> None:
    # Act
    presets = PyPSAFramework().view_presets

    # Assert
    assert [
        (
            preset.id,
            preset.title,
            preset.query.component_type,
            preset.query.expression,
            preset.query.group_by,
            preset.query.aggregate,
        )
        for preset in presets
        if preset.query.expressions is None
    ] == _PRESETS
    assert [
        (
            preset.id,
            preset.title,
            preset.query.component_type,
            preset.query.expressions,
            preset.query.aggregate,
        )
        for preset in presets
        if preset.query.expressions is not None
    ] == _TABLES
    assert all(
        preset.query.group_by == ["carrier"] and preset.query.expression == ""
        for preset in presets
        if preset.query.expressions is not None
    )
    assert all((preset.query.over_time, preset.query.filter) == (None, None) for preset in presets)
