"""Tests for the tz_ps_pypsa static components"""

from __future__ import annotations

from types import SimpleNamespace
from typing import Any

import pandas as pd
from tz_ps_dw_models import Framework, NetworkModel
from tz_ps_pypsa import FRAMEWORK_NAME
from tz_ps_pypsa.models import Bus


def _mock_components(
    list_name: str, defaults: dict[str, Any], rows: dict[str, dict[str, Any]]
) -> SimpleNamespace:
    """Build a duck-typed stand-in for a pypsa.Components table, without depending
    on pypsa itself: `defaults` is the registry-default value per attribute, and
    `rows` gives the per-component overrides (missing attributes fall back to
    their default, mirroring how pypsa.Network.add() fills in the static table)."""
    defaults_df = pd.DataFrame({"default": defaults})
    static_df = pd.DataFrame.from_dict(
        {
            name: {attr: overrides.get(attr, default) for attr, default in defaults.items()}
            for name, overrides in rows.items()
        },
        orient="index",
    )
    return SimpleNamespace(empty=False, list_name=list_name, defaults=defaults_df, static=static_df)


def _mock_example_1_network() -> SimpleNamespace:
    """A pypsa-free stand-in for the network built by pypsa_example_1 in
    test_import_pypsa.py: two buses, two loads, two generators, one line."""
    buses = _mock_components(
        "buses",
        defaults={"v_nom": 1.0, "x": 0.0, "y": 0.0, "carrier": "AC"},
        rows={"zone_1": {}, "zone_2": {}},
    )
    loads = _mock_components(
        "loads",
        defaults={"bus": "", "p_set": 0.0, "q_set": 0.0},
        rows={
            "load_1": {"bus": "zone_1", "p_set": 500.0},
            "load_2": {"bus": "zone_2", "p_set": 1500.0},
        },
    )
    generators = _mock_components(
        "generators",
        defaults={"bus": "", "p_nom": 0.0, "marginal_cost": 0.0, "marginal_cost_quadratic": 0.0},
        rows={
            "gen_1": {
                "bus": "zone_1",
                "p_nom": 2000.0,
                "marginal_cost": 10.0,
                "marginal_cost_quadratic": 0.005,
            },
            "gen_2": {
                "bus": "zone_2",
                "p_nom": 2000.0,
                "marginal_cost": 13.0,
                "marginal_cost_quadratic": 0.01,
            },
        },
    )
    lines = _mock_components(
        "lines",
        defaults={"bus0": "", "bus1": "", "x": 0.0, "s_nom": 0.0},
        rows={"line_1": {"bus0": "zone_1", "bus1": "zone_2", "x": 0.01, "s_nom": 400.0}},
    )
    return SimpleNamespace(name="Mock Example 1", components=[buses, loads, generators, lines])


class TestFrameworkName:
    def test_check_framework_name(self) -> None:
        assert FRAMEWORK_NAME == "PyPSA"


class TestFrameworkRegistration:
    def test_check_framework_registration(self) -> None:
        framework = Framework.get(FRAMEWORK_NAME)
        assert framework is not None

    def test_framework_builder(self) -> None:
        metadata = {"name": "zone_1", "component_type": "buses", "x": 100, "y": 200}
        framework = Framework.get(FRAMEWORK_NAME)
        bus = framework.make_component(metadata)
        assert bus is not None
        assert isinstance(bus, Bus)
        assert bus.x == 100
        assert bus.y == 200


class TestFrameworkImportNetwork:
    def test_import_network_reads_mock_example_1(self) -> None:
        mock_network = _mock_example_1_network()
        framework = Framework.get(FRAMEWORK_NAME)

        network = framework.import_network(mock_network)

        assert isinstance(network, NetworkModel)
        assert network.name == mock_network.name
        assert len(network.components) == 7

        buses = network.of_type("buses")
        assert len(buses) == 2
        assert buses[0].name == "zone_1"
        assert buses[0].metadata == {}
        assert buses[1].name == "zone_2"
        assert buses[1].metadata == {}

        loads = network.of_type("loads")
        assert len(loads) == 2
        assert loads[0].name == "load_1"
        assert loads[0].metadata == {"bus": "zone_1", "p_set": 500}
        assert loads[1].name == "load_2"
        assert loads[1].metadata == {"bus": "zone_2", "p_set": 1500}

        generators = network.of_type("generators")
        assert len(generators) == 2
        assert generators[0].name == "gen_1"
        assert generators[0].metadata == {
            "bus": "zone_1",
            "p_nom": 2000,
            "marginal_cost": 10,
            "marginal_cost_quadratic": 0.005,
        }
        assert generators[1].name == "gen_2"
        assert generators[1].metadata == {
            "bus": "zone_2",
            "p_nom": 2000,
            "marginal_cost": 13,
            "marginal_cost_quadratic": 0.01,
        }

        lines = network.of_type("lines")
        assert len(lines) == 1
        assert lines[0].name == "line_1"
        assert lines[0].metadata == {"bus0": "zone_1", "bus1": "zone_2", "x": 0.01, "s_nom": 400}
