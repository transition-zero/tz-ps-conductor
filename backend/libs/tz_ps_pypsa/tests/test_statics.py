"""Tests for the tz_ps_pypsa static components"""

from __future__ import annotations

import json
import math
from types import SimpleNamespace
from typing import Any

import pandas as pd
import pypsa
import pytest
from tz_ps_dw_models import ComponentModel, Framework, NetworkModel
from tz_ps_pypsa import FRAMEWORK_NAME, import_pypsa_network
from tz_ps_pypsa.models import Bus, Generator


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

        result = import_pypsa_network(network)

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
            import_pypsa_network(candidate)

    def test_rejects_object_missing_components(self) -> None:
        network = SimpleNamespace(name="n")
        with pytest.raises(TypeError, match="must have a 'components' property"):
            import_pypsa_network(network)

    def test_rejects_component_missing_empty(self) -> None:
        component = SimpleNamespace(list_name="buses")
        network = SimpleNamespace(name="n", components=[component])
        with pytest.raises(TypeError, match="must have an 'empty' boolean property"):
            import_pypsa_network(network)

    def test_rejects_component_with_non_bool_empty(self) -> None:
        component = SimpleNamespace(empty=0, list_name="buses")
        network = SimpleNamespace(name="n", components=[component])
        with pytest.raises(TypeError, match="must have an 'empty' boolean property"):
            import_pypsa_network(network)

    def test_rejects_component_missing_list_name(self) -> None:
        component = SimpleNamespace(empty=False)
        network = SimpleNamespace(name="n", components=[component])
        with pytest.raises(TypeError, match="must have a 'list_name' property"):
            import_pypsa_network(network)

    def test_rejects_component_missing_defaults(self) -> None:
        component = SimpleNamespace(empty=False, list_name="buses")
        network = SimpleNamespace(name="n", components=[component])
        with pytest.raises(TypeError, match="must have a 'defaults' property"):
            import_pypsa_network(network)

    def test_rejects_component_with_non_dataframe_defaults(self) -> None:
        component = SimpleNamespace(empty=False, list_name="buses", defaults={"default": {}})
        network = SimpleNamespace(name="n", components=[component])
        with pytest.raises(TypeError, match="must have a 'defaults' property"):
            import_pypsa_network(network)

    def test_rejects_component_missing_static(self) -> None:
        defaults_df = pd.DataFrame({"default": []}, index=pd.Index([], name="name"))
        component = SimpleNamespace(empty=False, list_name="buses", defaults=defaults_df)
        network = SimpleNamespace(name="n", components=[component])
        with pytest.raises(TypeError, match="must have a 'static' property"):
            import_pypsa_network(network)

    def test_rejects_component_with_non_dataframe_static(self) -> None:
        defaults_df = pd.DataFrame({"default": []}, index=pd.Index([], name="name"))
        component = SimpleNamespace(
            empty=False, list_name="buses", defaults=defaults_df, static={"not": "a dataframe"}
        )
        network = SimpleNamespace(name="n", components=[component])
        with pytest.raises(TypeError, match="must have a 'static' property"):
            import_pypsa_network(network)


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


class TestImportPypsaNetworkOutputAttributes:
    """The components `defaults` table carries a `status` column of
    'Input (required)' / 'Input (optional)' / 'Output'. The generated models are
    projected from the Input attributes only and are `extra="forbid"`, so Output
    attributes must not be read in as metadata -- otherwise every component of a
    solved network fails validation and lands on the generic ComponentModel
    fallback intended for unmodelled component types.
    """

    def test_output_attributes_are_not_imported_as_metadata(self) -> None:
        network = import_pypsa_network(_pypsa_solved_generator())

        generators = network.of_type("generators")
        assert len(generators) == 1
        assert generators[0].metadata == {"bus": "zone_1", "p_nom": 2000, "marginal_cost": 10}

    def test_solved_network_still_yields_typed_components(self) -> None:
        network = import_pypsa_network(_pypsa_solved_generator())

        generators = network.of_type("generators")
        assert len(generators) == 1
        assert type(generators[0]) is Generator


class TestImportPypsaNetworkNaNValues:
    """A NaN *value* against a non-NaN default is imported as a bare float('nan').

    Noticing NaN as non-default is not itself wrong -- NaN really is different
    from the inf default, and dropping that on the floor would lose information.
    The problem is the *representation*, on two counts:

      - It cannot be serialised. json.dumps(..., allow_nan=False) raises, so the
        component cannot leave the process, whatever NaN is taken to mean.
      - `p_nom_max` is typed `ExtendedFloat` (`float | Literal["Infinity",
        "-Infinity", "NaN"]`), which already spells an unset numeric as the
        *string* "NaN". A float NaN is a `float`, so pydantic validates it
        happily and nothing complains until serialisation.

    Two readings are defensible, and which applies is a call for the author:

      - NaN means "explicitly unset" -> keep it, encoded as the "NaN" string.
      - NaN means "missing data" (what it usually means once a network has been
        round-tripped through CSV/netCDF) -> fall back to the default and omit it.

    What is not defensible is the current outcome, which is neither: it is just
    whatever `NaN != inf` happens to return. These tests therefore assert only
    the common ground of both readings -- no bare float NaN survives the import,
    and metadata must serialise. Either fix above satisfies both.
    """

    @staticmethod
    def _nan_valued_generator() -> pypsa.Network:
        n = pypsa.Network(name="PyPSA NaN")
        n.add("Bus", "zone_1")
        n.add("Generator", "gen_1", bus="zone_1", p_nom=5)
        # p_nom_max defaults to inf, so NaN here reads as "non-default".
        n.generators.loc["gen_1", "p_nom_max"] = float("nan")
        return n

    def test_nan_value_is_not_imported_as_bare_float_nan(self) -> None:
        """Passes whether NaN is encoded as the "NaN" string or omitted entirely;
        fails only on the current bare float('nan')."""
        network = import_pypsa_network(self._nan_valued_generator())

        metadata = network.of_type("generators")[0].metadata
        nan_keys = [k for k, v in metadata.items() if isinstance(v, float) and math.isnan(v)]
        assert nan_keys == []

    def test_imported_metadata_is_json_serialisable(self) -> None:
        """allow_nan=False because Python emits a bare `NaN` token by default,
        which is not legal JSON and is rejected by strict parsers downstream."""
        network = import_pypsa_network(self._nan_valued_generator())

        metadata = network.of_type("generators")[0].metadata
        json.dumps(metadata, allow_nan=False)
