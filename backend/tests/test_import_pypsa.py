"""Tests for the tz_ps_pypsa static components"""

from __future__ import annotations

import json
import math
from types import SimpleNamespace
from typing import Any

import pandas as pd
import pypsa
import pytest
from tz_ps_models import ComponentModel
from tz_ps_pypsa import FRAMEWORK_NAME
from tz_ps_pypsa.models import Bus, Generator, Line, Load

from tz_ps_composer.network import Network

# Real PyPSA v1.2.4 standard type names, named once so a version rename is a
# single-line change rather than a hunt across every assertion.
STD_LINE = "NAYY 4x50 SE"
STD_TRAFO = "0.25 MVA 10/0.4 kV"


def _series(network: Network, name: str, component_type: str, attribute: str) -> Any:
    """The per-timestep series attached to a component's attribute, or None."""
    component = network.get(component_type, name)
    assert component is not None
    parameter = component.get_parameter(attribute)
    return parameter.values if parameter is not None else None


def _series_for(network: Network, name: str, component_type: str) -> list[str]:
    """The attributes of a component that currently carry a series."""
    component = network.get(component_type, name)
    assert component is not None
    return [parameter.attribute for parameter in component.parameters]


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
    assert len(network.components) == 7

    buses = network.of_type("Bus")
    assert len(buses) == 2
    assert isinstance(buses[0], Bus)
    assert buses[0].name == "zone_1"
    assert buses[0].metadata == {}
    assert isinstance(buses[1], Bus)
    assert buses[1].name == "zone_2"
    assert buses[1].metadata == {}

    loads = network.of_type("Load")
    assert len(loads) == 2
    assert isinstance(loads[0], Load)
    assert loads[0].name == "load_1"
    assert loads[0].metadata == {"bus": "zone_1", "p_set": 500}
    assert isinstance(loads[1], Load)
    assert loads[1].name == "load_2"
    assert loads[1].metadata == {"bus": "zone_2", "p_set": 1500}

    lines = network.of_type("Line")
    assert len(lines) == 1
    assert isinstance(lines[0], Line)
    assert lines[0].name == "line_1"
    with_carrier = {"carrier": "AC"} if solved else {}
    assert lines[0].metadata == {
        "bus0": "zone_1",
        "bus1": "zone_2",
        **with_carrier,
        "x": 0.01,
        "s_nom": 400,
    }

    generators = network.of_type("Generator")
    assert len(generators) == 2
    assert isinstance(generators[0], Generator)
    assert generators[0].name == "gen_1"
    with_control = {"control": "Slack"} if solved else {}
    assert generators[0].metadata == {
        "bus": "zone_1",
        **with_control,
        "p_nom": 2000,
        "marginal_cost": 10,
        "marginal_cost_quadratic": 0.005,
    }
    assert isinstance(generators[1], Generator)
    assert generators[1].name == "gen_2"
    assert generators[1].metadata == {
        "bus": "zone_2",
        "p_nom": 2000,
        "marginal_cost": 13,
        "marginal_cost_quadratic": 0.01,
    }


def _pypsa_solved_generator() -> pypsa.Network:
    """A network whose generator has an output attribute populated.

    `optimize()` writes the Output-status attributes (`p_nom_opt`, `p`, `mu_*`,
    ...) back onto the static tables. `p_nom_opt` is set directly here so the
    test does not need a solver.
    """
    n = pypsa.Network(name="PyPSA Solved")
    n.add("Bus", "zone_1")
    n.add("Generator", "gen_1", bus="zone_1", p_nom=2000, marginal_cost=10)
    n.generators.loc["gen_1", "p_nom_opt"] = 1234.0
    return n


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
        pypsa_n.optimize(include_objective_constant=False)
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
        component = SimpleNamespace(empty=False, name="Widget", defaults=defaults, static=static)
        network = SimpleNamespace(name="n", components=[component])

        result = Network.import_network(FRAMEWORK_NAME, network)

        widgets = result.of_type("Widget")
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

    def test_rejects_component_missing_name(self) -> None:
        component = SimpleNamespace(empty=False)
        network = SimpleNamespace(name="n", components=[component])
        with pytest.raises(TypeError, match="must have a 'name' property"):
            Network.import_network(FRAMEWORK_NAME, network)

    def test_rejects_component_missing_defaults(self) -> None:
        component = SimpleNamespace(empty=False, name="Bus")
        network = SimpleNamespace(name="n", components=[component])
        with pytest.raises(TypeError, match="must have a 'defaults' property"):
            Network.import_network(FRAMEWORK_NAME, network)

    def test_rejects_component_with_non_dataframe_defaults(self) -> None:
        component = SimpleNamespace(empty=False, name="Bus", defaults={"default": {}})
        network = SimpleNamespace(name="n", components=[component])
        with pytest.raises(TypeError, match="must have a 'defaults' property"):
            Network.import_network(FRAMEWORK_NAME, network)

    def test_rejects_component_missing_static(self) -> None:
        defaults_df = pd.DataFrame({"default": []}, index=pd.Index([], name="name"))
        component = SimpleNamespace(empty=False, name="Bus", defaults=defaults_df)
        network = SimpleNamespace(name="n", components=[component])
        with pytest.raises(TypeError, match="must have a 'static' property"):
            Network.import_network(FRAMEWORK_NAME, network)

    def test_rejects_component_with_non_dataframe_static(self) -> None:
        defaults_df = pd.DataFrame({"default": []}, index=pd.Index([], name="name"))
        component = SimpleNamespace(
            empty=False, name="Bus", defaults=defaults_df, static={"not": "a dataframe"}
        )
        network = SimpleNamespace(name="n", components=[component])
        with pytest.raises(TypeError, match="must have a 'static' property"):
            Network.import_network(FRAMEWORK_NAME, network)


class TestImportPypsaNetworkOutputAttributes:
    """The components `defaults` table carries a `status` column of
    'Input (required)' / 'Input (optional)' / 'Output'. The generated models are
    projected from the Input attributes only and are `extra="forbid"`, so Output
    attributes must not be read in as metadata -- otherwise every component of a
    solved network fails validation and lands on the generic ComponentModel
    fallback intended for unmodelled component types.
    """

    def test_output_attributes_are_not_imported_as_metadata(self) -> None:
        network = Network.import_network(FRAMEWORK_NAME, _pypsa_solved_generator())

        generators = network.of_type("Generator")
        assert len(generators) == 1
        assert generators[0].metadata == {"bus": "zone_1", "p_nom": 2000, "marginal_cost": 10}

    def test_solved_network_still_yields_typed_components(self) -> None:
        network = Network.import_network(FRAMEWORK_NAME, _pypsa_solved_generator())

        generators = network.of_type("Generator")
        assert len(generators) == 1
        assert isinstance(generators[0], Generator)


class TestImportPypsaNetworkNaNValues:
    """Spotting NaN as non-default is fine; copying it in as a bare float isn't --
    it won't serialise, and ExtendedFloat already spells an unset numeric as the
    string "NaN". These fail on that bare float, and would pass whether you encode
    it as "NaN" or drop it back to the default.
    """

    @staticmethod
    def _nan_valued_generator() -> pypsa.Network:
        n = pypsa.Network(name="PyPSA NaN")
        n.add("Bus", "zone_1")
        n.add("Generator", "gen_1", bus="zone_1", p_nom=5)
        # p_nom_max defaults to inf, so NaN here reads as "non-default".
        n.generators.loc["gen_1", "p_nom_max"] = float("nan")
        return n

    def test_nan_value_is_not_imported_as_float_nan(self) -> None:
        """Passes whether NaN is encoded as the "NaN" string or omitted entirely;
        fails only on the current bare float('nan')."""
        pypsa_network = self._nan_valued_generator()
        network = Network.import_network(FRAMEWORK_NAME, pypsa_network)

        metadata = network.of_type("Generator")[0].metadata
        nan_keys = [k for k, v in metadata.items() if isinstance(v, float) and math.isnan(v)]
        assert nan_keys == []

    def test_imported_metadata_is_json_serialisable(self) -> None:
        """allow_nan=False because Python emits a bare `NaN` token by default,
        which is not legal JSON and is rejected by strict parsers downstream."""
        network = Network.import_network(FRAMEWORK_NAME, self._nan_valued_generator())

        metadata = network.of_type("Generator")[0].metadata
        json.dumps(metadata, allow_nan=False)


class TestImportClassifiesLineAndTransformerTypes:
    """Real-pypsa belt-and-braces for issue #66. The pypsa-free member suite is
    the acceptance suite; these prove the same classification against a genuine
    pypsa.Network, exercising the type(n)() standard-table reconstruction."""

    def test_referenced_and_user_line_types_stored_pristine_dropped(self) -> None:
        n = pypsa.Network(name="types")
        n.add("Bus", "b0")
        n.add("Bus", "b1")
        n.add("LineType", "my_hvdc_type", r_per_length=0.01)  # user-defined
        n.add("Line", "l1", bus0="b0", bus1="b1", type="my_hvdc_type")  # references user type
        n.add("Line", "l2", bus0="b0", bus1="b1", type=STD_LINE)  # references standard
        network = Network.import_network(FRAMEWORK_NAME, n)

        stored = {c.name for c in network.of_type("LineType")}
        assert stored == {"my_hvdc_type", STD_LINE}  # pristine unref standards dropped

    def test_referenced_standard_line_type_carries_values(self) -> None:
        n = pypsa.Network(name="types")
        n.add("Bus", "b0")
        n.add("Bus", "b1")
        n.add("Line", "l1", bus0="b0", bus1="b1", type=STD_LINE)
        network = Network.import_network(FRAMEWORK_NAME, n)

        stored = {c.name: c for c in network.of_type("LineType")}
        assert stored[STD_LINE].metadata["r_per_length"] == 0.642

    def test_edited_standard_line_type_stored_when_unreferenced(self) -> None:
        n = pypsa.Network(name="types")
        n.line_types.loc[STD_LINE, "r_per_length"] = 999.0  # in-place edit
        network = Network.import_network(FRAMEWORK_NAME, n)

        stored = {c.name for c in network.of_type("LineType")}
        assert stored == {STD_LINE}

    def test_referenced_standard_transformer_type_stored(self) -> None:
        n = pypsa.Network(name="types")
        n.add("Bus", "b0", v_nom=10.0)
        n.add("Bus", "b1", v_nom=0.4)
        n.add("Transformer", "t1", bus0="b0", bus1="b1", type=STD_TRAFO)
        network = Network.import_network(FRAMEWORK_NAME, n)

        stored = {c.name for c in network.of_type("TransformerType")}
        assert stored == {STD_TRAFO}


class TestImportPypsaNetworkDynamics:
    """Per-timestep (time-varying) attributes on a PyPSA network are imported as
    series, keyed to the network timesteps, while static-only components keep
    their scalar values untouched.
    """

    @staticmethod
    def _series_generator(
        p_max_pu: list[float] | None = None, name: str = "PyPSA Series"
    ) -> pypsa.Network:
        n = pypsa.Network(name=name)
        n.set_snapshots(pd.date_range("2024-01-01", periods=3, freq="h"))  # type: ignore[arg-type]
        n.add("Bus", "zone_1")
        n.add(
            "Generator",
            "solar",
            bus="zone_1",
            p_nom=100,
            p_max_pu=[0.1, 0.5, 0.9] if p_max_pu is None else p_max_pu,
        )
        return n

    def test_per_timestep_series_is_imported(self) -> None:
        network = Network.import_network(FRAMEWORK_NAME, self._series_generator())

        assert len(network.timesteps) == 3
        assert _series(network, "solar", "Generator", "p_max_pu") == (0.1, 0.5, 0.9)
        assert _series_for(network, "solar", "Generator") == ["p_max_pu"]

    def test_timesteps_of_a_static_only_network_are_imported_verbatim(self) -> None:
        # A default PyPSA network has the single timestep "now" and no dynamics.
        network = Network.import_network(FRAMEWORK_NAME, pypsa.Network(name="static"))

        assert network.timesteps == ("now",)
        assert network.of_type("Generator") == []

    def test_static_only_component_alongside_a_series_keeps_its_scalar(self) -> None:
        n = self._series_generator()
        n.add("Generator", "wind", bus="zone_1", p_nom=50, p_max_pu=0.8)  # static scalar
        network = Network.import_network(FRAMEWORK_NAME, n)

        # solar carries the series; wind carries none and keeps its static value.
        assert _series(network, "solar", "Generator", "p_max_pu") == (0.1, 0.5, 0.9)
        assert _series(network, "wind", "Generator", "p_max_pu") is None
        assert _series_for(network, "wind", "Generator") == []
        wind = network.get("Generator", "wind")
        assert wind is not None
        assert wind.metadata["p_max_pu"] == 0.8

    def test_solved_output_series_is_not_imported(self) -> None:
        # `p` is an Output attribute: even once a solve populates it, it must not
        # be imported as a series (only input attributes carry series).
        n = self._series_generator()
        n.generators_t["p"] = pd.DataFrame({"solar": [10.0, 50.0, 90.0]}, index=n.snapshots)
        network = Network.import_network(FRAMEWORK_NAME, n)

        assert _series(network, "solar", "Generator", "p") is None
        assert _series_for(network, "solar", "Generator") == ["p_max_pu"]

    def test_non_finite_series_survives_a_full_dump_validate_round_trip(self) -> None:
        # Merge bar, end to end on real PyPSA: import -> model_dump -> model_validate
        # -> equality, with a series carrying NaN, +inf and -inf. Non-finite floats
        # are stored as the ExtendedFloat sentinel strings and must round-trip as
        # those strings (a bare NaN/inf would break equality and emit invalid JSON).
        n = self._series_generator(
            p_max_pu=[float("nan"), float("inf"), float("-inf")], name="PyPSA Non-finite Series"
        )
        network = Network.import_network(FRAMEWORK_NAME, n)
        sentinels = ("NaN", "Infinity", "-Infinity")
        assert _series(network, "solar", "Generator", "p_max_pu") == sentinels

        dumped = network.model_dump()
        # The sentinel strings keep the dump valid JSON: allow_nan=False rejects a
        # bare NaN/inf, so this raises if a non-finite float ever leaked past them.
        json.dumps(dumped, allow_nan=False)

        restored = Network.load_model(dumped)

        assert restored == network
        assert _series(restored, "solar", "Generator", "p_max_pu") == sentinels
