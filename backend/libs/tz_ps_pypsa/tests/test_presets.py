from __future__ import annotations

from tz_ps_pypsa import PyPSAFramework

_EMISSIONS = (
    "where(Generator.efficiency > 0, "
    "supply(Generator) / Generator.efficiency * Generator.carrier.co2_emissions)"
)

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
        "curtailment(Generator)",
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
        "Capacity by bus, coloured by carrier",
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
    ("line-capacity", "Line capacity", "Line", "Line.s_nom", ["component"], "sum"),
    ("link-capacity", "Link capacity", "Link", "Link.p_nom", ["component"], "sum"),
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
    ("co2", "CO₂", "Generator", f"sum({_EMISSIONS})", [], "sum"),
    (
        "total-curtailment",
        "Total curtailment",
        "Generator",
        "sum(curtailment(Generator))",
        [],
        "sum",
    ),
    (
        "peak-line-loading",
        "Peak line loading",
        "Line",
        "100 * max(where(Line.s_nom_opt > 0, abs(Line.p0) / Line.s_nom_opt))",
        [],
        "sum",
    ),
]


def test_the_presets_are_the_charts_and_metrics_that_were_drawn_query_for_query() -> None:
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
    ] == _PRESETS
    assert all(
        (preset.query.expressions, preset.query.over_time, preset.query.filter)
        == (None, None, None)
        for preset in presets
    )
