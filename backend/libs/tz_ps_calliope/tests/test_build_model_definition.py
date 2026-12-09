from __future__ import annotations

from collections.abc import Hashable
from typing import Any

import pandas as pd
import pytest
import yaml
from pydantic import ValidationError
from tz_ps_calliope import CalliopeFramework
from tz_ps_calliope.export import build_model_definition
from tz_ps_models import Parameter, ValueKind

from tz_ps_conductor import Network

_MATH = """\
extra_a:
  parameters:
    a: {default: 1}
milp: null
base:
  parameters:
    flow_out_eff: {default: 0.5}
extra_b:
  parameters:
    b: {default: 2}
"""


def test_global_math_exports_in_mapping_order() -> None:
    # Arrange
    network = Network("model", "calliope")
    network.add_component("Global", "global", math=_MATH)

    # Act
    exported = build_model_definition(network.model, {})

    # Assert
    init = exported.definition["config"]["init"]
    assert init["math_paths"] == {
        "extra_a": "math/extra_a.yaml",
        "base": "math/base.yaml",
        "extra_b": "math/extra_b.yaml",
    }
    assert init["extra_math"] == ["extra_a", "milp", "extra_b"]
    assert exported.math_files == {
        "math/extra_a.yaml": {"parameters": {"a": {"default": 1}}},
        "math/base.yaml": {"parameters": {"flow_out_eff": {"default": 0.5}}},
        "math/extra_b.yaml": {"parameters": {"b": {"default": 2}}},
    }


def test_a_replacement_for_the_mode_is_not_in_extra_math() -> None:
    network = Network("model", "calliope")
    network.add_component("Global", "global", mode="base", math="base:\n  parameters: {}\n")

    init = build_model_definition(network.model, {}).definition["config"]["init"]

    assert init["math_paths"] == {"base": "math/base.yaml"}
    assert init["mode"] == "base"
    assert "extra_math" not in init


def _build_two_node_network() -> Network:
    network = Network("model", "calliope")
    network.timesteps = list(pd.date_range("2005-01-01", periods=2, freq="h"))
    network.add_component("Global", "global", ensure_feasibility=True)
    network.add_component("Node", "region1", latitude=40.0)
    network.add_component("Node", "region2")
    tech = CalliopeFramework().build_component(
        {
            "component_type": "Tech",
            "name": "ccgt",
            "base_tech": "supply",
            "unmapped": {"name": "Gas", "color": "#E37A72"},
            "flow_cap_max": 100.0,
            "carrier_out[carriers=power]": True,
            "carrier_out[carriers=gas]": False,
            "cost_flow_cap[costs=monetary]": 750.0,
        }
    )
    network.add_component(tech)
    network.add_component("TechNode", "ccgt@region1", tech="ccgt", node="region1")
    network.add_component(
        "TechNode", "ccgt@region2", tech="ccgt", node="region2", flow_cap_max=50.0
    )
    return network


def test_a_tech_definition_holds_its_settings_and_free_text() -> None:
    exported = build_model_definition(_build_two_node_network().model, {})

    assert exported.definition["techs"] == {
        "ccgt": {
            "base_tech": "supply",
            "carrier_out": ["power"],
            "name": "Gas",
            "color": "#E37A72",
        }
    }
    assert exported.definition["nodes"] == {
        "region1": {"techs": {"ccgt": None}},
        "region2": {"techs": {"ccgt": None}},
    }
    assert exported.definition["config"]["build"] == {"ensure_feasibility": True}


def test_a_value_any_tech_node_holds_is_exported_per_node_only() -> None:
    exported = build_model_definition(_build_two_node_network().model, {})

    rows = {
        name: table["value"].to_dict()
        for name, table in exported.data_tables.items()
        if name.startswith("constant__")
    }
    assert rows == {
        "constant__nodes__number": {("region1", "latitude"): 40.0},
        "constant__nodes_techs__number": {
            ("region1", "ccgt", "flow_cap_max"): 100.0,
            ("region2", "ccgt", "flow_cap_max"): 50.0,
        },
        "constant__costs_techs__number": {("monetary", "ccgt", "cost_flow_cap"): 750.0},
    }
    assert exported.definition["data_tables"]["constant__nodes_techs__number"] == {
        "table": "constant__nodes_techs__number",
        "rows": ["nodes", "techs", "inputs"],
    }


def _network_with_constant_parameter(attribute: str, value: float) -> Network:
    network = Network("model", "calliope")
    network.timesteps = list(pd.date_range("2005-01-01", periods=2, freq="h"))
    network.add_component("Global", "global")
    network.add_component("Node", "a")
    network.add_component(
        "Tech", "ccgt", base_tech="supply", **{"carrier_out[carriers=power]": True}
    )
    network.add_component("TechNode", "ccgt@a", tech="ccgt", node="a")
    tech = next(c for c in network.model.components if c.name == "ccgt")
    tech.set_parameter(
        Parameter(attribute=attribute, values=(value,), value_kind=ValueKind.CONSTANT)
    )
    return network


def _constant_rows(network: Network) -> dict[str, dict[Hashable, Any]]:
    exported = build_model_definition(network.model, {})
    return {
        name: table["value"].to_dict()
        for name, table in exported.data_tables.items()
        if name.startswith("constant__")
    }


def test_a_constant_held_as_a_parameter_is_exported() -> None:
    network = _network_with_constant_parameter("flow_cap_max", 123.0)

    rows = _constant_rows(network)

    assert rows == {"constant__techs__number": {("ccgt", "flow_cap_max"): 123.0}}


def test_a_constant_parameter_on_an_output_attribute_is_not_exported() -> None:
    network = _network_with_constant_parameter("flow_cap", 123.0)

    rows = _constant_rows(network)

    assert rows == {}


def test_a_series_on_an_output_attribute_is_not_exported() -> None:
    # Arrange
    network = _build_two_node_network()
    timesteps = list(network.model.timesteps)
    frames = {
        ("TechNode", "flow_out[carriers=power]"): pd.DataFrame(
            {"ccgt@region1": [1.0, 2.0]}, index=timesteps
        ),
        ("TechNode", "source_use_max"): pd.DataFrame({"ccgt@region1": [3.0, 4.0]}, index=timesteps),
    }

    # Act
    exported = build_model_definition(network.model, frames)

    # Assert
    exported_families = {
        family
        for name, table in exported.data_tables.items()
        if name.startswith("series__")
        for family in table.columns.get_level_values("inputs")
    }
    assert exported_families == {"source_use_max"}


@pytest.mark.parametrize(
    "column",
    [
        [1.0 + 2.0j, 3.0 + 0.0j],
        pd.to_datetime(["2020-01-01", "2020-01-02"]),
        pd.to_timedelta([1, 2], "s"),
    ],
    ids=["complex", "dates", "durations"],
)
def test_a_series_with_no_float64_form_is_refused_rather_than_cast(column: Any) -> None:
    network = _build_two_node_network()
    frames = {
        ("TechNode", "source_use_max"): pd.DataFrame(
            {"ccgt@region1": column}, index=list(network.model.timesteps)
        )
    }

    with pytest.raises(ValidationError, match="valid number"):
        build_model_definition(network.model, frames)


def test_math_files_hold_the_content_calliope_reads() -> None:
    network = Network("model", "calliope")
    network.add_component(
        "Global", "global", math="custom:\n  parameters:\n    x: {default: .inf}\n"
    )

    exported = build_model_definition(network.model, {})

    assert yaml.safe_load(yaml.safe_dump(exported.math_files["math/custom.yaml"])) == {
        "parameters": {"x": {"default": float("inf")}}
    }


def test_a_value_with_no_dimension_is_keyed_by_its_name_alone() -> None:
    # Calliope turns a one-level MultiIndex into a tuple-named input, ("bigM",).
    network = Network("model", "calliope")
    network.add_component("Global", "global", bigM=1e6)

    exported = build_model_definition(network.model, {})

    table = exported.data_tables["constant__no_dimensions__number"]
    assert not isinstance(table.index, pd.MultiIndex)
    assert table["value"].to_dict() == {"bigM": 1e6}
