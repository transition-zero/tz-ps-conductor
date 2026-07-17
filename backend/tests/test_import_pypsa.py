"""Tests for the tz_ps_pypsa static components"""

from __future__ import annotations

from types import SimpleNamespace
from typing import Any

import pandas as pd
import pypsa
import pytest
from tz_ps_dw_models import ComponentModel
from tz_ps_pypsa import FRAMEWORK_NAME

from tz_ps_composer.network import Network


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


def _validate_example_1(network: Network, solved: bool = False) -> None:
    assert len(network.components) == 7 if not solved else 8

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

    lines = network.of_type("lines")
    assert len(lines) == 1
    assert lines[0].name == "line_1"
    with_carrier = {"carrier": "AC"} if solved else {}
    assert lines[0].metadata == {
        "bus0": "zone_1",
        "bus1": "zone_2",
        **with_carrier,
        "x": 0.01,
        "s_nom": 400,
    }

    generators = network.of_type("generators")
    assert len(generators) == 2
    assert generators[0].name == "gen_1"
    with_control = {"control": "Slack"} if solved else {}
    assert generators[0].metadata == {
        "bus": "zone_1",
        **with_control,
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

    if solved:
        ## Expected to have a sub-network
        sub_network = network.of_type("sub_networks")
        assert len(sub_network) == 1
        assert sub_network[0].name == "0"
        assert sub_network[0].metadata == {}


class TestImportPypsaNetwork:
    def test_can_import_default_network(self) -> None:
        pypsa_n = pypsa.Network()
        network = Network.import_network(FRAMEWORK_NAME, pypsa_n)
        assert isinstance(network, Network)
        assert network.name == pypsa_n.name
        assert len(network.components) == 0

    def test_can_import_named_empty_network(self) -> None:
        pypsa_n = pypsa.Network(name="PyPSA Empty Network")
        network = Network.import_network(FRAMEWORK_NAME, pypsa_n)
        assert isinstance(network, Network)
        assert network.name == pypsa_n.name
        assert len(network.components) == 0

    def test_can_import_just_buses(self) -> None:
        pypsa_n = pypsa.Network(name="PyPSA Buses")
        pypsa_n.add("Bus", "bus_1")
        pypsa_n.add("Bus", "bus_2")
        network = Network.import_network(FRAMEWORK_NAME, pypsa_n)
        assert isinstance(network, Network)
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
        network = Network.import_network(FRAMEWORK_NAME, pypsa_n)
        assert isinstance(network, Network)
        assert network.name == pypsa_n.name
        assert len(network.components) == 2
        assert network.components[0].name == "bus_1"
        assert network.components[0].metadata == {"x": 100, "y": 150}
        assert network.components[1].name == "bus_2"
        assert network.components[1].metadata == {}

    def test_can_import_example_1(self) -> None:
        pypsa_n = _pypsa_example_1()
        network = Network.import_network(FRAMEWORK_NAME, pypsa_n)

        assert isinstance(network, Network)
        assert network.name == pypsa_n.name
        _validate_example_1(network)

    def test_can_import_example_1_solved(self) -> None:
        pypsa_n = _pypsa_example_1()
        pypsa_n.optimize()
        network = Network.import_network(FRAMEWORK_NAME, pypsa_n)

        assert isinstance(network, Network)
        assert network.name == pypsa_n.name
        _validate_example_1(network, solved=True)


class TestImportPypsaNetworkUnsupportedComponentType:
    """component_type values with no dedicated pydantic model (i.e. not in the
    generated Component union, and not one of the blacklisted *_types tables)
    should still be read in, falling back to the generic ComponentModel."""

    def test_reads_unsupported_component_type_via_generic_fallback(self) -> None:
        defaults = pd.DataFrame({"default": {"name": "", "foo": 0.0, "bar": "default-bar"}})
        static = pd.DataFrame(
            {
                "foo": {"widget_1": 42.0, "widget_2": 0.0},
                "bar": {"widget_1": "custom", "widget_2": "default-bar"},
            }
        )
        component = SimpleNamespace(
            empty=False, list_name="widgets", defaults=defaults, static=static
        )
        network = SimpleNamespace(name="n", components=[component])

        result = Network.import_network(FRAMEWORK_NAME, network)

        widgets = result.of_type("widgets")
        assert len(widgets) == 2

        assert widgets[0].name == "widget_1"
        assert type(widgets[0]) is ComponentModel
        assert widgets[0].metadata == {"foo": 42.0, "bar": "custom"}

        assert widgets[1].name == "widget_2"
        assert type(widgets[1]) is ComponentModel
        assert widgets[1].metadata == {}


class TestImportPypsaNetworkRejectsNonPypsaObjects:
    """import_pypsa_network duck-types its input; feeding it objects that don't
    structurally look like a PyPSA Network should fail with a clear TypeError
    rather than an obscure AttributeError."""

    @pytest.mark.parametrize(
        "candidate",
        [
            object(),
            None,
            {"name": "not-a-network"},
            SimpleNamespace(name=123),
            SimpleNamespace(name=None),
        ],
        ids=["bare-object", "none", "dict", "non-string-name", "none-name"],
    )
    def test_rejects_object_without_a_valid_name(self, candidate: Any) -> None:
        with pytest.raises(TypeError, match="must have a 'name' property"):
            Network.import_network(FRAMEWORK_NAME, candidate)

    def test_rejects_object_missing_components(self) -> None:
        network = SimpleNamespace(name="n")
        with pytest.raises(TypeError, match="must have a 'components' property"):
            Network.import_network(FRAMEWORK_NAME, network)

    def test_rejects_component_missing_empty(self) -> None:
        component = SimpleNamespace(list_name="buses")
        network = SimpleNamespace(name="n", components=[component])
        with pytest.raises(TypeError, match="must have an 'empty' boolean property"):
            Network.import_network(FRAMEWORK_NAME, network)

    def test_rejects_component_with_non_bool_empty(self) -> None:
        component = SimpleNamespace(empty=0, list_name="buses")
        network = SimpleNamespace(name="n", components=[component])
        with pytest.raises(TypeError, match="must have an 'empty' boolean property"):
            Network.import_network(FRAMEWORK_NAME, network)

    def test_rejects_component_missing_list_name(self) -> None:
        component = SimpleNamespace(empty=False)
        network = SimpleNamespace(name="n", components=[component])
        with pytest.raises(TypeError, match="must have a 'list_name' property"):
            Network.import_network(FRAMEWORK_NAME, network)

    def test_rejects_component_missing_defaults(self) -> None:
        component = SimpleNamespace(empty=False, list_name="buses")
        network = SimpleNamespace(name="n", components=[component])
        with pytest.raises(TypeError, match="must have a 'defaults' property"):
            Network.import_network(FRAMEWORK_NAME, network)

    def test_rejects_component_with_non_dataframe_defaults(self) -> None:
        component = SimpleNamespace(empty=False, list_name="buses", defaults={"default": {}})
        network = SimpleNamespace(name="n", components=[component])
        with pytest.raises(TypeError, match="must have a 'defaults' property"):
            Network.import_network(FRAMEWORK_NAME, network)

    def test_rejects_component_missing_static(self) -> None:
        defaults_df = pd.DataFrame({"default": []}, index=pd.Index([], name="name"))
        component = SimpleNamespace(empty=False, list_name="buses", defaults=defaults_df)
        network = SimpleNamespace(name="n", components=[component])
        with pytest.raises(TypeError, match="must have a 'static' property"):
            Network.import_network(FRAMEWORK_NAME, network)

    def test_rejects_component_with_non_dataframe_static(self) -> None:
        defaults_df = pd.DataFrame({"default": []}, index=pd.Index([], name="name"))
        component = SimpleNamespace(
            empty=False, list_name="buses", defaults=defaults_df, static={"not": "a dataframe"}
        )
        network = SimpleNamespace(name="n", components=[component])
        with pytest.raises(TypeError, match="must have a 'static' property"):
            Network.import_network(FRAMEWORK_NAME, network)
