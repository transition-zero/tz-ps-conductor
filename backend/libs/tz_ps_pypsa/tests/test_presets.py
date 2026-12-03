from __future__ import annotations

from tz_ps_models import ChartPanelContent, MetricPanel, ViewPreset
from tz_ps_pypsa import PyPSAFramework

_EMISSIONS = (
    "where(Generator.efficiency > 0, "
    "supply(Generator) / Generator.efficiency * Generator.carrier.co2_emissions)"
)

# id, title, result, component type, formula id, formula name, expression, unit, x, colour,
# aggregate, type, resolution
_PRESETS = [
    (
        "dispatch",
        "Dispatch over time by carrier",
        True,
        "Generator",
        "attribute:Generator.p",
        "p",
        "Generator.p",
        None,
        "time",
        "carrier",
        "sum",
        "stacked-column",
        "as-modelled",
    ),
    (
        "generation-share",
        "Generation share by carrier",
        True,
        "Generator",
        "measure:supply(Generator)",
        "supply",
        "supply(Generator)",
        None,
        "carrier",
        None,
        "sum",
        "pie",
        "as-modelled",
    ),
    (
        "nodal-prices",
        "Nodal prices over time by bus",
        True,
        "Bus",
        "attribute:Bus.marginal_price",
        "marginal_price",
        "Bus.marginal_price",
        None,
        "time",
        "component",
        "mean",
        "line",
        "as-modelled",
    ),
    (
        "state-of-charge",
        "Storage state of charge over time",
        True,
        "StorageUnit",
        "attribute:StorageUnit.state_of_charge",
        "state_of_charge",
        "StorageUnit.state_of_charge",
        None,
        "time",
        None,
        "sum",
        "line",
        "as-modelled",
    ),
    (
        "curtailment",
        "Curtailment by carrier",
        True,
        "Generator",
        "measure:curtailment(Generator)",
        "curtailment",
        "curtailment(Generator)",
        None,
        "carrier",
        None,
        "sum",
        "column",
        "as-modelled",
    ),
    (
        "emissions",
        "Emissions by carrier",
        True,
        "Generator",
        "calculated:emissions",
        "Emissions",
        _EMISSIONS,
        "t",
        "carrier",
        None,
        "sum",
        "column",
        "as-modelled",
    ),
    (
        "line-loading",
        "Line loading",
        True,
        "Line",
        "calculated:line-loading",
        "Line loading",
        "where(Line.s_nom_opt > 0, max(abs(Line.p0), over=time) / Line.s_nom_opt)",
        None,
        "component",
        None,
        "sum",
        "bar",
        "as-modelled",
    ),
    (
        "investment-cost",
        "Investment cost by carrier",
        True,
        "Generator",
        "measure:capex(Generator)",
        "capex",
        "capex(Generator)",
        None,
        "carrier",
        None,
        "sum",
        "column",
        "as-modelled",
    ),
    (
        "operating-cost",
        "Operating cost by carrier",
        True,
        "Generator",
        "measure:opex(Generator)",
        "opex",
        "opex(Generator)",
        None,
        "carrier",
        None,
        "sum",
        "column",
        "as-modelled",
    ),
    (
        "installed-capacity",
        "Installed capacity by carrier",
        False,
        "Generator",
        "attribute:Generator.p_nom",
        "p_nom",
        "Generator.p_nom",
        None,
        "carrier",
        None,
        "sum",
        "column",
        "as-modelled",
    ),
    (
        "capacity-by-bus",
        "Capacity by bus, coloured by carrier",
        False,
        "Generator",
        "attribute:Generator.p_nom",
        "p_nom",
        "Generator.p_nom",
        None,
        "bus",
        "carrier",
        "sum",
        "stacked-column",
        "as-modelled",
    ),
    (
        "demand",
        "Demand over time",
        False,
        "Load",
        "attribute:Load.p_set",
        "p_set",
        "Load.p_set",
        None,
        "time",
        None,
        "sum",
        "line",
        "as-modelled",
    ),
    (
        "availability",
        "Availability over time by carrier",
        False,
        "Generator",
        "attribute:Generator.p_max_pu",
        "p_max_pu",
        "Generator.p_max_pu",
        None,
        "time",
        "carrier",
        "mean",
        "line",
        "daily",
    ),
    (
        "line-capacity",
        "Line capacity",
        False,
        "Line",
        "attribute:Line.s_nom",
        "s_nom",
        "Line.s_nom",
        None,
        "component",
        None,
        "sum",
        "bar",
        "as-modelled",
    ),
    (
        "link-capacity",
        "Link capacity",
        False,
        "Link",
        "attribute:Link.p_nom",
        "p_nom",
        "Link.p_nom",
        None,
        "component",
        None,
        "sum",
        "bar",
        "as-modelled",
    ),
    (
        "storage-power",
        "Storage power by carrier",
        False,
        "StorageUnit",
        "attribute:StorageUnit.p_nom",
        "p_nom",
        "StorageUnit.p_nom",
        None,
        "carrier",
        None,
        "sum",
        "column",
        "as-modelled",
    ),
    (
        "storage-energy",
        "Storage energy by carrier",
        False,
        "StorageUnit",
        "calculated:storage-energy",
        "Energy capacity",
        "StorageUnit.p_nom * StorageUnit.max_hours",
        "MWh",
        "carrier",
        None,
        "sum",
        "column",
        "as-modelled",
    ),
    (
        "marginal-cost",
        "Marginal cost by carrier",
        False,
        "Generator",
        "attribute:Generator.marginal_cost",
        "marginal_cost",
        "Generator.marginal_cost",
        None,
        "carrier",
        None,
        "mean",
        "column",
        "as-modelled",
    ),
    (
        "capital-cost",
        "Capital cost by carrier",
        False,
        "Generator",
        "attribute:Generator.capital_cost",
        "capital_cost",
        "Generator.capital_cost",
        None,
        "carrier",
        None,
        "mean",
        "column",
        "as-modelled",
    ),
]


def test_the_presets_are_the_nineteen_charts_value_for_value() -> None:
    # Act
    presets = PyPSAFramework().view_presets

    # Assert
    described = []
    for preset in presets:
        panel = preset.panel
        assert isinstance(panel, ChartPanelContent)
        assert panel.value is not None
        assert (panel.preset, panel.facet, panel.x_limit, panel.filter) == (
            preset.id,
            None,
            "largest",
            None,
        )
        described.append(
            (
                preset.id,
                preset.title,
                panel.result,
                panel.component_type,
                panel.value.id,
                panel.value.name,
                panel.value.expression,
                panel.value.unit,
                panel.x,
                panel.colour,
                panel.aggregate.value,
                panel.type.value,
                panel.resolution.value,
            )
        )
    assert described == _PRESETS


def test_a_preset_over_time_is_full_width_and_any_other_half() -> None:
    # Act
    sizes = {
        (preset.panel.cols, preset.panel.rows)
        for preset in PyPSAFramework().view_presets
        if isinstance(preset.panel, ChartPanelContent) and preset.panel.x == "time"
    }
    other_sizes = {
        (preset.panel.cols, preset.panel.rows)
        for preset in PyPSAFramework().view_presets
        if isinstance(preset.panel, ChartPanelContent) and preset.panel.x != "time"
    }

    # Assert
    assert (sizes, other_sizes) == ({(12, 9)}, {(6, 7)})


def _list_presets(*, result: bool) -> list[ViewPreset]:
    return [
        preset
        for preset in PyPSAFramework().view_presets
        if isinstance(preset.panel, ChartPanelContent) and preset.panel.result is result
    ]


def test_the_overview_holds_every_preset_that_reads_inputs_alone() -> None:
    # Act
    overview = PyPSAFramework().default_views[0]

    # Assert
    assert (overview.id, overview.name, overview.needs_results) == ("default", "Overview", False)
    assert [panel.id for panel in overview.panels] == [
        preset.id for preset in _list_presets(result=False)
    ]
    assert [panel.model_dump(exclude={"id"}) for panel in overview.panels] == [
        preset.panel.model_dump() for preset in _list_presets(result=False)
    ]


def test_results_opens_with_four_metrics_then_every_preset_that_needs_a_solve() -> None:
    # Act
    results = PyPSAFramework().default_views[1]

    # Assert
    assert (results.id, results.name, results.needs_results) == ("results", "Results", True)
    panels = results.panels
    metrics = panels[:4]
    assert all(isinstance(panel, MetricPanel) for panel in metrics)
    assert [(panel.id, panel.cols, panel.rows) for panel in metrics] == [
        ("objective", 3, 2),
        ("co2", 3, 2),
        ("total-curtailment", 3, 2),
        ("peak-line-loading", 3, 2),
    ]
    assert [panel.id for panel in panels[4:]] == [
        preset.id for preset in _list_presets(result=True)
    ]
    assert [panel.model_dump(exclude={"id"}) for panel in panels[4:]] == [
        preset.panel.model_dump() for preset in _list_presets(result=True)
    ]


def test_the_default_metrics_read_the_objective_fact_and_the_run_summary_formulas() -> None:
    # Act
    sources = [
        panel.source.model_dump()
        for panel in PyPSAFramework().default_views[1].panels[:4]
        if isinstance(panel, MetricPanel)
    ]

    # Assert
    assert sources == [
        {"kind": "run_fact", "name": "objective"},
        {
            "kind": "formula",
            "component_type": "Generator",
            "value": {
                "id": "calculated:total-emissions",
                "name": "CO₂",
                "expression": f"sum({_EMISSIONS})",
                "unit": "t",
            },
            "aggregate": "sum",
            "filter": None,
        },
        {
            "kind": "formula",
            "component_type": "Generator",
            "value": {
                "id": "calculated:total-curtailment",
                "name": "Total curtailment",
                "expression": "sum(curtailment(Generator))",
                "unit": "MWh",
            },
            "aggregate": "sum",
            "filter": None,
        },
        {
            "kind": "formula",
            "component_type": "Line",
            "value": {
                "id": "calculated:peak-line-loading",
                "name": "Peak line loading",
                "expression": (
                    "100 * max(where(Line.s_nom_opt > 0, abs(Line.p0) / Line.s_nom_opt))"
                ),
                "unit": "%",
            },
            "aggregate": "sum",
            "filter": None,
        },
    ]
