"""Tests for the tz_ps_pypsa static components"""

from __future__ import annotations

import pypsa
from tz_ps_dw_models import NetworkModel
from tz_ps_pypsa import FRAMEWORK_NAME, import_pypsa_network


def _pypsa_example_1() -> pypsa.Network:
    n = pypsa.Network(name="PyPSA Example 1")
    n.add("Bus", "zone_1")
    n.add("Bus", "zone_2")
    n.add("Load", "load_1", bus="zone_1", p_set=500)
    n.add("Load", "load_2", bus="zone_2", p_set=1500)
    n.add(
        "Generator",
        "gen_1",
        bus="zone_1",
        p_nom=2000,
        marginal_cost=10,
        marginal_cost_quadratic=0.005,
    )
    n.add(
        "Generator",
        "gen_2",
        bus="zone_2",
        p_nom=2000,
        marginal_cost=13,
        marginal_cost_quadratic=0.01,
    )
    n.add("Line", "line_1", bus0="zone_1", bus1="zone_2", x=0.01, s_nom=400)
    return n


class TestFrameworkName:
    def test_check_framework_name(self) -> None:
        assert FRAMEWORK_NAME == "PyPSA"


class TestImportPypsaNetwork:
    def test_can_import_default_network(self) -> None:
        pypsa_n = pypsa.Network()
        network = import_pypsa_network(pypsa_n)
        assert isinstance(network, NetworkModel)
        assert network.name == pypsa_n.name
        assert len(network.components) == 0

    def test_can_import_named_empty_network(self) -> None:
        pypsa_n = pypsa.Network(name="PyPSA Empty Network")
        network = import_pypsa_network(pypsa_n)
        assert isinstance(network, NetworkModel)
        assert network.name == pypsa_n.name
        assert len(network.components) == 0

    def test_can_import_just_buses(self) -> None:
        pypsa_n = pypsa.Network(name="PyPSA Buses")
        pypsa_n.add("Bus", "bus_1")
        pypsa_n.add("Bus", "bus_2")
        network = import_pypsa_network(pypsa_n)
        assert isinstance(network, NetworkModel)
        assert network.name == pypsa_n.name
        assert len(network.components) == 2
        assert network.components[0].name == "bus_1"
        assert network.components[0].metadata == {}
        assert network.components[1].name == "bus_2"
        assert network.components[1].metadata == {}

    def test_can_import_just_buses_with_metadata(self) -> None:
        pypsa_n = pypsa.Network(name="PyPSA Buses")
        pypsa_n.add("Bus", "bus_1", x=100.0, y=150.0)
        pypsa_n.add("Bus", "bus_2")
        network = import_pypsa_network(pypsa_n)
        assert isinstance(network, NetworkModel)
        assert network.name == pypsa_n.name
        assert len(network.components) == 2
        assert network.components[0].name == "bus_1"
        assert network.components[0].metadata == {"x": 100, "y": 150}
        assert network.components[1].name == "bus_2"
        assert network.components[1].metadata == {}

    def test_can_import_example_1(self) -> None:
        pypsa_n = _pypsa_example_1()
        network = import_pypsa_network(pypsa_n)

        assert isinstance(network, NetworkModel)

        assert network.name == pypsa_n.name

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
