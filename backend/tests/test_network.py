"""Tests for the hand-written Network container model (#27)."""

from __future__ import annotations

import pytest
import tz_ps_pypsa
from pydantic import ValidationError
from tz_ps_dw_models import ComponentModel
from tz_ps_pypsa.models import Bus, Generator, Line, Load

from tz_ps_composer.network import Network


def _example_1() -> Network:
    """PyPSA's example-1 (two-zone market): seven components."""
    n = Network(framework=tz_ps_pypsa.FRAMEWORK_NAME, name="example-1")
    n.add("buses", "zone_1")
    n.add("buses", "zone_2")
    n.add("loads", "load_1", bus="zone_1", p_set=500)
    n.add("loads", "load_2", bus="zone_2", p_set=1500)
    n.add("generators", "gen_1", bus="zone_1", p_nom=2000, marginal_cost=10)
    n.add("generators", "gen_2", bus="zone_2", p_nom=2000, marginal_cost=13)
    n.add("lines", "line_1", bus0="zone_1", bus1="zone_2", x=0.01, s_nom=400)
    return n


class TestAdd:
    def test_returns_the_typed_instance(self) -> None:
        n = Network(name="n", framework=tz_ps_pypsa.FRAMEWORK_NAME)
        generator = n.add("generators", "gen_1", bus="zone_1", p_nom=2000)
        assert isinstance(generator, Generator)
        assert generator.p_nom == 2000.0

    def test_add_rejects_invalid_name(self) -> None:
        with pytest.raises(ValueError, match="non-empty"):
            Network(name="n", framework=tz_ps_pypsa.FRAMEWORK_NAME).add("buses", "")
        with pytest.raises(ValueError, match="non-empty"):
            Network(name="n", framework=tz_ps_pypsa.FRAMEWORK_NAME).add("buses", " ")
        with pytest.raises(ValueError, match="leading/trailing whitespace"):
            Network(name="n", framework=tz_ps_pypsa.FRAMEWORK_NAME).add("buses", " zone_1 ")

    def test_unknown_type_rejected(self) -> None:
        with pytest.raises(ValidationError, match="component_type"):
            Network(name="n", framework=tz_ps_pypsa.FRAMEWORK_NAME).add("widgets", "w1")

    def test_typo_attribute_rejected_before_attaching(self) -> None:
        n = Network(name="n", framework=tz_ps_pypsa.FRAMEWORK_NAME)
        with pytest.raises(ValidationError):
            n.add("generators", "gen_1", bus="zone_1", p_nomm=2000)
        assert n.components == ()

    def test_duplicate_type_and_name_rejected(self) -> None:
        n = Network(name="n", framework=tz_ps_pypsa.FRAMEWORK_NAME)
        n.add("buses", "zone_1")
        with pytest.raises(ValueError, match=r"'zone_1'.*'buses'"):
            n.add("buses", "zone_1")

    def test_same_name_different_type_is_fine(self) -> None:
        n = Network(name="n", framework=tz_ps_pypsa.FRAMEWORK_NAME)
        n.add("buses", "alpha")
        n.add("generators", "alpha", bus="alpha")
        assert len(n.components) == 2

    def test_add_component_attaches_a_constructed_instance(self) -> None:
        """The typed route: construct the concrete class, then attach."""
        n = Network(name="n", framework=tz_ps_pypsa.FRAMEWORK_NAME)
        generator = Generator(name="gen_1", bus="zone_1", p_nom=2000)
        assert n.add_component(generator) is generator
        assert n.get("generators", "gen_1") is generator

    def test_add_component_rejects_duplicates(self) -> None:
        n = Network(name="n", framework=tz_ps_pypsa.FRAMEWORK_NAME)
        n.add("buses", "zone_1")
        with pytest.raises(ValueError, match=r"'zone_1'.*'buses'"):
            n.add_component(Bus(name="zone_1"))


class TestRemove:
    def test_remove_detaches_and_returns(self) -> None:
        n = _example_1()
        line = n.remove("lines", "line_1")
        assert isinstance(line, Line)
        assert n.get("lines", "line_1") is None
        assert len(n.components) == 6

    def test_remove_missing_raises(self) -> None:
        with pytest.raises(ValueError, match=r"no component 'ghost'"):
            _example_1().remove("buses", "ghost")

    def test_remove_component_typed_route(self) -> None:
        n = _example_1()
        bus = n.get("buses", "zone_2")
        assert bus is not None
        assert n.remove_component(bus) is bus
        assert n.get("buses", "zone_2") is None

    def test_remove_leaves_dangling_references_alone(self) -> None:
        """Documented scope: no cross-reference cleanup on remove."""
        n = _example_1()
        n.remove("buses", "zone_1")
        line = n.get("lines", "line_1")
        assert isinstance(line, Line)
        assert line.bus0 == "zone_1"  # still points at the removed bus


class TestLookup:
    def test_get_hit_and_miss(self) -> None:
        n = _example_1()
        line = n.get("lines", "line_1")
        assert isinstance(line, Line)
        assert n.get("lines", "line_2") is None
        assert n.get("buses", "line_1") is None  # name exists, wrong type

    def test_of_type_filters_in_insertion_order(self) -> None:
        n = _example_1()
        loads = n.of_type("loads")
        assert [c.name for c in loads] == ["load_1", "load_2"]
        assert all(isinstance(c, Load) for c in loads)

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
        n.add("generators", "gen_1", bus="b1")

        n.name = "renamed"

        assert {c.name for c in n.components} == {"b1", "gen_1"}
        assert n.get("buses", "b1") is not None
        assert n.get("generators", "gen_1") is not None

    def test_duplicates_rejected_on_load_not_just_via_add(self) -> None:
        payload = {
            "framework": tz_ps_pypsa.FRAMEWORK_NAME,
            "name": "n",
            "components": [
                {"component_type": "buses", "name": "zone_1"},
                {"component_type": "buses", "name": "zone_1"},
            ],
        }
        with pytest.raises(ValidationError, match="duplicate component"):
            Network.load_model(payload)


class TestRoundTrip:
    def test_example_1_assembles(self) -> None:
        n = _example_1()
        assert len(n.components) == 7
        assert {c.component_type for c in n.components} == {
            "buses",
            "generators",
            "lines",
            "loads",
        }

    def test_serialisation_round_trip_rehydrates_concrete_types(self) -> None:
        n = _example_1()
        dumped = n.model_dump()
        restored = Network.load_model(dumped)
        assert restored == n

        assert isinstance(restored.get("buses", "zone_1"), Bus)
        assert isinstance(restored.get("generators", "gen_2"), Generator)
        assert restored.get("generators", "gen_2") == n.get("generators", "gen_2")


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
            n._get_framework()


class TestUnregisteredFramework:
    def test_add_creates_component_model(self) -> None:
        n = Network(name="n", framework="unknown")
        c = n.add("buses", "zone_1")
        assert isinstance(c, ComponentModel)
        assert c.name == "zone_1"
        assert c.component_type == "buses"

    def test_add_with_valid_metadata_attributes(self) -> None:
        n = Network(name="n", framework="unknown")
        c = n.add("buses", "zone_1", v_nom=110.0)
        assert c.metadata["v_nom"] == 110.0

    def test_add_rejects_invalid_attribute_type(self) -> None:
        n = Network(name="n", framework="unknown")
        with pytest.raises(ValueError, match="Invalid component attributes"):
            n.add("buses", "zone_1", tags=["a", "b"])


class TestAddOrReplace:
    def test_add_or_replace_new_component_returns_none(self) -> None:
        n = Network(name="n", framework=tz_ps_pypsa.FRAMEWORK_NAME)
        result = n.add_or_replace("buses", "zone_1")
        assert result is None
        assert n.get("buses", "zone_1") is not None

    def test_add_or_replace_existing_returns_old_component(self) -> None:
        n = Network(name="n", framework=tz_ps_pypsa.FRAMEWORK_NAME)
        first = n.add("buses", "zone_1")
        old = n.add_or_replace("buses", "zone_1")
        assert old is first

    def test_add_or_replace_component_new_returns_none(self) -> None:
        n = Network(name="n", framework=tz_ps_pypsa.FRAMEWORK_NAME)
        bus = Bus(name="zone_1")
        assert n.add_or_replace_component(bus) is None
        assert n.get("buses", "zone_1") is bus

    def test_add_or_replace_component_existing_returns_old(self) -> None:
        n = Network(name="n", framework=tz_ps_pypsa.FRAMEWORK_NAME)
        first = n.add("buses", "zone_1")
        old = n.add_or_replace_component(Bus(name="zone_1"))
        assert old is first


class TestRemoveIfPresent:
    def test_remove_if_present_returns_none_when_absent(self) -> None:
        n = Network(name="n", framework=tz_ps_pypsa.FRAMEWORK_NAME)
        assert n.remove_if_present("buses", "ghost") is None

    def test_remove_component_if_present_detaches_and_returns(self) -> None:
        n = _example_1()
        bus = n.get("buses", "zone_1")
        assert bus is not None
        assert n.remove_component_if_present(bus) is bus
        assert n.get("buses", "zone_1") is None

    def test_remove_component_if_present_returns_none_when_absent(self) -> None:
        n = Network(name="n", framework=tz_ps_pypsa.FRAMEWORK_NAME)
        assert n.remove_component_if_present(Bus(name="ghost")) is None


class TestSolve:
    def test_solve_raises_for_unregistered_framework(self) -> None:
        n = Network(name="n", framework="unknown")
        with pytest.raises(ValueError, match="not registered"):
            n.solve()

    def test_solve_raises_not_implemented_for_registered_framework(self) -> None:
        n = Network(name="n", framework=tz_ps_pypsa.FRAMEWORK_NAME)
        with pytest.raises(NotImplementedError):
            n.solve()
