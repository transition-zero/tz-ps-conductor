"""Tests for the hand-written Network container model (#27)."""

from __future__ import annotations

import pytest
import tz_ps_pypsa
from pydantic import ValidationError
from tz_ps_models import ComponentModel, Framework
from tz_ps_pypsa.models import Bus, Generator, Line, Load

from tz_ps_composer.network import Network


def _example_1() -> Network:
    """PyPSA's example-1 (two-zone market): seven components."""
    n = Network(framework=tz_ps_pypsa.FRAMEWORK_NAME, name="example-1")
    n.add("Bus", "zone_1")
    n.add("Bus", "zone_2")
    n.add("Load", "load_1", bus="zone_1", p_set=500)
    n.add("Load", "load_2", bus="zone_2", p_set=1500)
    n.add("Generator", "gen_1", bus="zone_1", p_nom=2000, marginal_cost=10)
    n.add("Generator", "gen_2", bus="zone_2", p_nom=2000, marginal_cost=13)
    n.add("Line", "line_1", bus0="zone_1", bus1="zone_2", x=0.01, s_nom=400)
    return n


class TestAdd:
    def test_returns_the_typed_instance(self) -> None:
        n = Network(name="n", framework=tz_ps_pypsa.FRAMEWORK_NAME)
        generator = n.add("Generator", "gen_1", bus="zone_1", p_nom=2000)
        assert isinstance(generator, Generator)
        assert generator.p_nom == 2000.0

    def test_add_rejects_invalid_name(self) -> None:
        with pytest.raises(ValueError, match="non-empty"):
            Network(name="n", framework=tz_ps_pypsa.FRAMEWORK_NAME).add("Bus", "")
        with pytest.raises(ValueError, match="non-empty"):
            Network(name="n", framework=tz_ps_pypsa.FRAMEWORK_NAME).add("Bus", " ")
        with pytest.raises(ValueError, match="leading/trailing whitespace"):
            Network(name="n", framework=tz_ps_pypsa.FRAMEWORK_NAME).add("Bus", " zone_1 ")

    def test_unknown_type_rejected(self) -> None:
        with pytest.raises(ValidationError, match="component_type"):
            Network(name="n", framework=tz_ps_pypsa.FRAMEWORK_NAME).add("Widget", "w1")

    def test_typo_attribute_rejected_before_attaching(self) -> None:
        n = Network(name="n", framework=tz_ps_pypsa.FRAMEWORK_NAME)
        with pytest.raises(ValidationError):
            n.add("Generator", "gen_1", bus="zone_1", p_nomm=2000)
        assert n.components == ()

    def test_duplicate_type_and_name_rejected(self) -> None:
        n = Network(name="n", framework=tz_ps_pypsa.FRAMEWORK_NAME)
        n.add("Bus", "zone_1")
        with pytest.raises(ValueError, match=r"'zone_1'.*'Bus'"):
            n.add("Bus", "zone_1")

    def test_same_name_different_type_is_fine(self) -> None:
        n = Network(name="n", framework=tz_ps_pypsa.FRAMEWORK_NAME)
        n.add("Bus", "alpha")
        n.add("Generator", "alpha", bus="alpha")
        assert len(n.components) == 2

    def test_add_component_attaches_a_constructed_instance(self) -> None:
        """The typed route: construct the concrete class, then attach."""
        n = Network(name="n", framework=tz_ps_pypsa.FRAMEWORK_NAME)
        generator = Generator(name="gen_1", bus="zone_1", p_nom=2000)
        assert n.add_component(generator) is generator
        assert n.get("Generator", "gen_1") is generator

    def test_add_component_rejects_duplicates(self) -> None:
        n = Network(name="n", framework=tz_ps_pypsa.FRAMEWORK_NAME)
        n.add("Bus", "zone_1")
        with pytest.raises(ValueError, match=r"'zone_1'.*'Bus'"):
            n.add_component(Bus(name="zone_1"))

    def test_add_component_rejects_undeclared_type(self) -> None:
        n = _example_1()
        widget = ComponentModel(component_type="Widget", name="w1")
        with pytest.raises(ValueError, match="Invalid component type Widget"):
            n.add_component(widget)


class TestRemove:
    def test_remove_detaches_and_returns(self) -> None:
        n = _example_1()
        line = n.remove("Line", "line_1")
        assert isinstance(line, Line)
        assert n.get("Line", "line_1") is None
        assert len(n.components) == 6

    def test_remove_missing_raises(self) -> None:
        with pytest.raises(ValueError, match=r"no component 'ghost'"):
            _example_1().remove("Bus", "ghost")

    def test_remove_component_typed_route(self) -> None:
        n = _example_1()
        bus = n.get("Bus", "zone_2")
        assert bus is not None
        assert n.remove_component(bus) is bus
        assert n.get("Bus", "zone_2") is None

    def test_remove_component_missing_raises(self) -> None:
        n = _example_1()
        with pytest.raises(ValueError, match=r"no component 'ghost'"):
            n.remove_component(Bus(name="ghost"))

    def test_remove_leaves_dangling_references_alone(self) -> None:
        """Documented scope: no cross-reference cleanup on remove."""
        n = _example_1()
        n.remove("Bus", "zone_1")
        line = n.get("Line", "line_1")
        assert isinstance(line, Line)
        assert line.bus0 == "zone_1"  # still points at the removed bus

    def test_remove_component_rejects_undeclared_type(self) -> None:
        n = _example_1()
        widget = ComponentModel(component_type="Widget", name="w1")
        with pytest.raises(ValueError, match="Invalid component type Widget"):
            n.remove_component(widget)


class TestLookup:
    def test_get_hit_and_miss(self) -> None:
        n = _example_1()
        line = n.get("Line", "line_1")
        assert isinstance(line, Line)
        assert n.get("Line", "line_2") is None
        assert n.get("Bus", "line_1") is None  # name exists, wrong type

    def test_of_type_filters_in_insertion_order(self) -> None:
        n = _example_1()
        loads = n.of_type("Load")
        assert [c.name for c in loads] == ["load_1", "load_2"]
        assert all(isinstance(c, Load) for c in loads)

    def test_of_type_accepts_component_type(self) -> None:
        n = _example_1()
        load_type = next(
            ct
            for ct in Framework.get(tz_ps_pypsa.FRAMEWORK_NAME).component_types
            if ct.name == "Load"
        )
        assert n.of_type(load_type) == n.of_type("Load")

    def test_empty_name_rejected(self) -> None:
        with pytest.raises(ValidationError):
            Network(name="", framework=tz_ps_pypsa.FRAMEWORK_NAME)

    def test_assignment_is_validated(self) -> None:
        """validate_assignment: rebinding fields re-runs the validators."""
        n = _example_1()
        with pytest.raises(ValidationError):
            n.name = ""
        with pytest.raises(ValueError, match="duplicate component"):
            n.components = [Bus(name="b"), Bus(name="b")]
        with pytest.raises(ValueError, match="duplicate components"):
            n.components = [
                Bus(name="b"),
                Bus(name="b"),
                Line(name="l", bus0="a", bus1="b"),
                Line(name="l", bus0="a", bus1="b"),
            ]
        with pytest.raises(ValueError, match="duplicate component"):
            n.components = [Bus(name="b"), Bus(name="b"), Bus(name="b")]

    def test_reassigning_name_preserves_added_components(self) -> None:
        """Reassigning an unrelated field must not drop components."""
        n = Network(name="n", framework=tz_ps_pypsa.FRAMEWORK_NAME)
        n.add_component(Bus(name="b1"))
        n.add("Generator", "gen_1", bus="b1")

        n.name = "renamed"

        assert {c.name for c in n.components} == {"b1", "gen_1"}
        assert n.get("Bus", "b1") is not None
        assert n.get("Generator", "gen_1") is not None

    def test_duplicates_rejected_on_load_not_just_via_add(self) -> None:
        payload = {
            "framework_name": tz_ps_pypsa.FRAMEWORK_NAME,
            "name": "n",
            "components": [
                {"component_type": "Bus", "name": "zone_1"},
                {"component_type": "Bus", "name": "zone_1"},
            ],
        }
        with pytest.raises(ValidationError, match="duplicate component"):
            Network.load_model(payload)


class TestRoundTrip:
    def test_example_1_assembles(self) -> None:
        n = _example_1()
        assert len(n.components) == 7
        assert {c.component_type for c in n.components} == {
            "Bus",
            "Generator",
            "Line",
            "Load",
        }

    def test_serialisation_round_trip_rehydrates_concrete_types(self) -> None:
        n = _example_1()
        dumped = n.model_dump()
        restored = Network.load_model(dumped)
        assert restored == n

        assert isinstance(restored.get("Bus", "zone_1"), Bus)
        assert isinstance(restored.get("Generator", "gen_2"), Generator)
        assert restored.get("Generator", "gen_2") == n.get("Generator", "gen_2")


class TestEquality:
    def test_equal_networks_match(self) -> None:
        assert _example_1() == _example_1()

    def test_not_equal_to_non_network(self) -> None:
        n = Network(name="n", framework=tz_ps_pypsa.FRAMEWORK_NAME)
        assert n != "not a network"
        assert n != 42

    def test_name_getter(self) -> None:
        n = Network(name="my-network", framework=tz_ps_pypsa.FRAMEWORK_NAME)
        assert n.name == "my-network"


class TestFramework:
    def test_framework_is_registered_true(self) -> None:
        n = Network(name="n", framework=tz_ps_pypsa.FRAMEWORK_NAME)
        assert n.framework_is_registered() is True

    def test_framework_is_registered_false(self) -> None:
        n = Network(name="n", framework="unknown")
        assert n.framework_is_registered() is False

    def test_get_framework_raises_for_unregistered(self) -> None:
        n = Network(name="n", framework="unknown")
        with pytest.raises(KeyError, match="not registered"):
            _ = n.framework

    def test_framework_name_getter(self) -> None:
        n = Network(name="n", framework=tz_ps_pypsa.FRAMEWORK_NAME)
        assert n.framework_name == Framework.normalise_name(tz_ps_pypsa.FRAMEWORK_NAME)

    def test_framework_name_setter(self) -> None:
        n = Network(name="n", framework=tz_ps_pypsa.FRAMEWORK_NAME)
        n.framework_name = "unknown"
        assert n.framework_name == "unknown"
        assert n.framework_is_registered() is False

    def test_framework_getter_returns_registered_framework(self) -> None:
        n = Network(name="n", framework=tz_ps_pypsa.FRAMEWORK_NAME)
        assert n.framework is Framework.get(tz_ps_pypsa.FRAMEWORK_NAME)

    def test_framework_setter_updates_framework_name(self) -> None:
        n = Network(name="n", framework="unknown")
        fw = Framework.get(tz_ps_pypsa.FRAMEWORK_NAME)
        n.framework = fw
        assert n.framework_name == fw.name.lower()
        assert n.framework is fw

    def test_framework_setter_rejects_non_framework(self) -> None:
        n = Network(name="n", framework=tz_ps_pypsa.FRAMEWORK_NAME)
        with pytest.raises(TypeError, match="must be Framework"):
            n.framework = "not-a-framework"  # type: ignore[assignment]


class TestUnregisteredFramework:
    def test_add_creates_component_model(self) -> None:
        n = Network(name="n", framework="unknown")
        c = n.add("Bus", "zone_1")
        assert isinstance(c, ComponentModel)
        assert c.name == "zone_1"
        assert c.component_type == "Bus"

    def test_add_with_valid_metadata_attributes(self) -> None:
        n = Network(name="n", framework="unknown")
        c = n.add("Bus", "zone_1", v_nom=110.0)
        assert c.metadata["v_nom"] == 110.0

    def test_add_rejects_invalid_attribute_type(self) -> None:
        n = Network(name="n", framework="unknown")
        with pytest.raises(ValueError, match="Invalid component attributes"):
            n.add("Bus", "zone_1", tags=["a", "b"])

    def test_component_methods_permissive_for_unregistered_framework(self) -> None:
        n = Network(name="n", framework="unknown")
        widget = ComponentModel(component_type="Widget", name="w1")
        assert n.add_component(widget) is widget
        assert n.remove_component_if_present(widget) is widget


class TestAddOrReplace:
    def test_add_or_replace_new_component_returns_none(self) -> None:
        n = Network(name="n", framework=tz_ps_pypsa.FRAMEWORK_NAME)
        result = n.add_or_replace("Bus", "zone_1")
        assert result is None
        assert n.get("Bus", "zone_1") is not None

    def test_add_or_replace_existing_returns_old_component(self) -> None:
        n = Network(name="n", framework=tz_ps_pypsa.FRAMEWORK_NAME)
        first = n.add("Bus", "zone_1")
        old = n.add_or_replace("Bus", "zone_1")
        assert old is first

    def test_add_or_replace_component_new_returns_none(self) -> None:
        n = Network(name="n", framework=tz_ps_pypsa.FRAMEWORK_NAME)
        bus = Bus(name="zone_1")
        assert n.add_or_replace_component(bus) is None
        assert n.get("Bus", "zone_1") is bus

    def test_add_or_replace_component_existing_returns_old(self) -> None:
        n = Network(name="n", framework=tz_ps_pypsa.FRAMEWORK_NAME)
        first = n.add("Bus", "zone_1")
        old = n.add_or_replace_component(Bus(name="zone_1"))
        assert old is first

    def test_add_or_replace_component_rejects_undeclared_type(self) -> None:
        n = _example_1()
        widget = ComponentModel(component_type="Widget", name="w1")
        with pytest.raises(ValueError, match="Invalid component type Widget"):
            n.add_or_replace_component(widget)


class TestRemoveIfPresent:
    def test_remove_if_present_returns_none_when_absent(self) -> None:
        n = Network(name="n", framework=tz_ps_pypsa.FRAMEWORK_NAME)
        assert n.remove_if_present("Bus", "ghost") is None

    def test_remove_component_if_present_detaches_and_returns(self) -> None:
        n = _example_1()
        bus = n.get("Bus", "zone_1")
        assert bus is not None
        assert n.remove_component_if_present(bus) is bus
        assert n.get("Bus", "zone_1") is None

    def test_remove_component_if_present_returns_none_when_absent(self) -> None:
        n = Network(name="n", framework=tz_ps_pypsa.FRAMEWORK_NAME)
        assert n.remove_component_if_present(Bus(name="ghost")) is None

    def test_remove_component_if_present_rejects_undeclared_type(self) -> None:
        n = _example_1()
        widget = ComponentModel(component_type="Widget", name="w1")
        with pytest.raises(ValueError, match="Invalid component type Widget"):
            n.remove_component_if_present(widget)

    def test_component_attached_via_setter_is_still_removable(self) -> None:
        """
        Should widget never be added in the first place if removing it causes
        "ValueError: Invalid component type Widget for PyPSA framework"?
        """
        n = _example_1()
        widget = ComponentModel(component_type="Widget", name="w1")
        n.components = [*n.components, widget]  # setter bypasses type validation
        assert n.get("Widget", "w1") is widget
        assert n.remove_component_if_present(widget) is widget


class TestTimesteps:
    def test_timesteps_default_empty(self) -> None:
        n = Network(name="n", framework=tz_ps_pypsa.FRAMEWORK_NAME)
        assert n.timesteps == ()

    def test_set_timesteps_and_read_back(self) -> None:
        n = Network(name="n", framework=tz_ps_pypsa.FRAMEWORK_NAME)
        n.timesteps = ["2024-01-01T00:00:00", "2024-01-01T01:00:00"]
        assert n.timesteps == ("2024-01-01T00:00:00", "2024-01-01T01:00:00")

    def test_set_timesteps_canonicalises(self) -> None:
        n = Network(name="n", framework=tz_ps_pypsa.FRAMEWORK_NAME)
        n.timesteps = [1, 2, 3]
        assert n.timesteps == ("1", "2", "3")


class TestSeries:
    """The public facade for per-timestep series on a Network."""

    @staticmethod
    def _with_timesteps() -> Network:
        network = Network(name="n", framework=tz_ps_pypsa.FRAMEWORK_NAME)
        network.timesteps = ["s0", "s1", "s2"]
        network.add("Bus", "zone_1")
        network.add("Generator", "solar", bus="zone_1")
        return network

    def test_set_get_series_for_remove_round_trip(self) -> None:
        network = self._with_timesteps()
        network.set_series("solar", "Generator", "p_max_pu", [0.1, 0.5, 0.9])
        assert network.get_series("solar", "Generator", "p_max_pu") == (0.1, 0.5, 0.9)
        assert "p_max_pu" in network.series_for("solar", "Generator")
        assert network.remove_series("solar", "Generator", "p_max_pu") == (0.1, 0.5, 0.9)
        assert network.get_series("solar", "Generator", "p_max_pu") is None

    def test_get_series_absent_is_none(self) -> None:
        assert self._with_timesteps().get_series("solar", "Generator", "p_max_pu") is None

    def test_series_for_deduplicates_attributes_across_selectors(self) -> None:
        network = self._with_timesteps()
        network.set_series("solar", "Generator", "p_max_pu", [0.1, 0.5, 0.9], {"fuel": "gas"})
        network.set_series("solar", "Generator", "p_max_pu", [0.2, 0.6, 1.0], {"fuel": "coal"})
        assert network.series_for("solar", "Generator") == ["p_max_pu"]

    def test_set_series_coerces_non_finite_to_sentinels(self) -> None:
        network = self._with_timesteps()
        network.set_series("solar", "Generator", "p_max_pu", [float("nan"), 0.5, float("inf")])
        assert network.get_series("solar", "Generator", "p_max_pu") == ("NaN", 0.5, "Infinity")

    def test_set_series_rejects_a_non_capable_attribute(self) -> None:
        network = self._with_timesteps()
        with pytest.raises(ValueError, match="series-capable"):
            network.set_series("zone_1", "Bus", "v_nom", [1.0, 1.0, 1.0])
