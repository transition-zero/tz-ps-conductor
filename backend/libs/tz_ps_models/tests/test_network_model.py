"""Tests for the NetworkModel container in tz_ps_models."""

from __future__ import annotations

from copy import deepcopy
from datetime import datetime
from typing import Any, Literal

import pytest
from pydantic import ValidationError
from tz_ps_models.component import ComponentKey, ComponentModel, ComponentType, PortFamily
from tz_ps_models.errors import Inconsistency, MalformedParameterError, UnknownFrameworkError
from tz_ps_models.framework import Framework
from tz_ps_models.job import FailureReason
from tz_ps_models.network import (
    NetworkKey,
    NetworkModel,
    document_without_results,
    list_output_parameters,
)
from tz_ps_models.parameter import (
    FieldReference,
    Parameter,
    ParameterType,
    ReferenceKind,
    ReferenceStrength,
    SeriesSupport,
    ValueKind,
    ValueType,
)
from tz_ps_models.types import NetworkStatus

# ---------------------------------------------------------------------------
# Helpers
# ---------------------------------------------------------------------------


def _component(name: str, component_type: str = "bus", **metadata: Any) -> ComponentModel:
    # `metadata` is Any rather than the scalar union because ComponentModel declares
    # `unmapped` as a dict, and mypy matches **kwargs against every field: a narrower
    # union collides with that field's invariant dict type.
    return ComponentModel(name=name, component_type=component_type, **metadata)


def _key(name: str, component_type: str = "bus") -> ComponentKey:
    return ComponentKey(name=name, component_type=component_type)


def _factory(data: dict[str, Any]) -> ComponentModel:
    extra = {k: v for k, v in data.items() if k not in ("name", "component_type", "metadata")}
    return ComponentModel(
        name=data["name"], component_type=data.get("component_type", "bus"), **extra
    )


@pytest.fixture(autouse=True)
def clear_framework_registry(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr("tz_ps_models.framework._frameworks", {})


class MockFramework(Framework):
    def __init__(self, name: str) -> None:
        self._name = name

    @property
    def name(self) -> str:
        return self._name

    def build_component(self, data: dict[str, Any]) -> ComponentModel:
        return _factory(data)

    def import_network(self, network: Any, *, name: str | None = None) -> NetworkModel:
        raise NotImplementedError("`import_network` not implemented")


@pytest.fixture()
def framework() -> Framework:
    return Framework.register(MockFramework("test_fw"))


def _network(**kwargs: Any) -> NetworkModel:
    return NetworkModel(name="n", framework_name="test_fw", **kwargs)


# ---------------------------------------------------------------------------
# Construction
# ---------------------------------------------------------------------------


class TestConstruction:
    def test_valid_empty_network(self, framework: Framework) -> None:
        network = _network()
        assert network.name == "n"
        assert network.framework_name == "test_fw"
        assert network.components == ()

    def test_network_extra_forbidden(self) -> None:
        with pytest.raises(ValidationError):
            NetworkModel(name="n", framework_name="test_fw", surprise="x")  # type: ignore[call-arg]

    def test_empty_name_rejected(self, framework: Framework) -> None:
        with pytest.raises(ValidationError, match="non-empty"):
            NetworkModel(name="", framework_name="test_fw")

    def test_whitespace_name_rejected(self, framework: Framework) -> None:
        with pytest.raises(ValidationError, match="non-empty"):
            NetworkModel(name="   ", framework_name="test_fw")

    def test_extra_field_rejected(self, framework: Framework) -> None:
        with pytest.raises(ValidationError, match="Extra inputs are not permitted"):
            NetworkModel(name="n", framework_name="test_fw", undeclared_field=1)  # type: ignore[call-arg]

    def test_framework_field_required(self) -> None:
        with pytest.raises(ValidationError):
            NetworkModel(name="n")  # type: ignore[call-arg]

    def test_empty_framework_rejected(self, framework: Framework) -> None:
        with pytest.raises(ValidationError, match="must not be empty"):
            NetworkModel(name="n", framework_name="")

    def test_whitespace_framework_rejected(self, framework: Framework) -> None:
        with pytest.raises(ValidationError, match="must not be empty"):
            NetworkModel(name="n", framework_name="   ")

    def test_project_defaults_to_empty_string(self, framework: Framework) -> None:
        network = _network()
        assert network.project_name == ""

    def test_project_round_trips(self, framework: Framework) -> None:
        network = _network(project_name="acme")
        assert network.project_name == "acme"

    def test_empty_project_is_allowed(self, framework: Framework) -> None:
        network = _network(project_name="")
        assert network.project_name == ""

    def test_whitespace_padded_project_rejected(self, framework: Framework) -> None:
        with pytest.raises(ValidationError, match="leading/trailing whitespace"):
            _network(project_name=" acme ")

    @pytest.mark.parametrize("name", ["north/south", "why?", "hash#tag", ".", ".."])
    def test_a_name_no_url_path_can_carry_is_rejected(
        self, framework: Framework, name: str
    ) -> None:
        with pytest.raises(ValidationError):
            NetworkModel(name=name, framework_name="test_fw")

    def test_a_project_no_url_path_can_carry_is_rejected(self, framework: Framework) -> None:
        with pytest.raises(ValidationError, match="may not contain"):
            _network(project_name="north/south")

    def test_a_component_name_a_url_path_cannot_carry_is_still_allowed(
        self, framework: Framework
    ) -> None:
        # A component is addressed by its collection, so refusing this would refuse an
        # imported network for a name the API never has to route to.
        network = _network()
        network.add_or_replace(ComponentModel(component_type="Widget", name="north/south"))
        assert [c.name for c in network.components] == ["north/south"]


# ---------------------------------------------------------------------------
# network_key property
# ---------------------------------------------------------------------------


class TestNetworkKey:
    def test_key_combines_project_and_name(self, framework: Framework) -> None:
        network = _network(project_name="acme")
        assert network.network_key == NetworkKey(project="acme", name="n")

    def test_key_uses_empty_project_by_default(self, framework: Framework) -> None:
        network = _network()
        assert network.network_key == NetworkKey(project="", name="n")


# ---------------------------------------------------------------------------
# framework property
# ---------------------------------------------------------------------------


class TestFrameworkProperty:
    def test_getter_returns_registered_framework(self, framework: Framework) -> None:
        network = _network()
        assert network.framework is framework

    def test_getter_raises_for_unregistered_framework(self) -> None:
        network = NetworkModel(name="n", framework_name="unknown")
        with pytest.raises(UnknownFrameworkError, match="not registered"):
            _ = network.framework

    def test_setter_updates_framework_name(self, framework: Framework) -> None:
        other = Framework.register(MockFramework("other_fw"))
        network = _network()
        network.framework = other
        assert network.framework_name == "other_fw"
        assert network.framework is other

    def test_setter_rejects_non_framework(self, framework: Framework) -> None:
        network = _network()
        with pytest.raises(TypeError, match="must be Framework"):
            network.framework = "not-a-framework"  # type: ignore[assignment]


# ---------------------------------------------------------------------------
# set_components
# ---------------------------------------------------------------------------


class TestSetComponents:
    def test_sets_components(self, framework: Framework) -> None:
        network = _network()
        network.set_components([_component("bus_1"), _component("gen_1", "generator")])
        assert len(network.components) == 2

    def test_empty_list_clears_components(self, framework: Framework) -> None:
        network = _network()
        network.set_components([_component("bus_1")])
        network.set_components([])
        assert network.components == ()

    def test_duplicate_single_pair_rejected(self, framework: Framework) -> None:
        network = _network()
        with pytest.raises(ValueError, match="duplicate component"):
            network.set_components([_component("bus_1"), _component("bus_1")])

    def test_duplicate_error_names_the_component(self, framework: Framework) -> None:
        network = _network()
        with pytest.raises(ValueError, match="bus_1"):
            network.set_components([_component("bus_1"), _component("bus_1")])

    def test_multiple_duplicate_pairs_reported(self, framework: Framework) -> None:
        network = _network()
        with pytest.raises(ValueError, match="duplicate components"):
            network.set_components(
                [
                    _component("bus_1"),
                    _component("bus_1"),
                    _component("gen_1", "generator"),
                    _component("gen_1", "generator"),
                ]
            )

    def test_same_name_different_type_is_not_duplicate(self, framework: Framework) -> None:
        network = _network()
        network.set_components([_component("alpha", "bus"), _component("alpha", "generator")])
        assert len(network.components) == 2


# ---------------------------------------------------------------------------
# add_or_replace
# ---------------------------------------------------------------------------


class TestAddOrReplace:
    def test_add_returns_none_when_new(self, framework: Framework) -> None:
        network = _network()
        old = network.add_or_replace(_component("bus_1"))
        assert old is None

    def test_replace_returns_old_component(self, framework: Framework) -> None:
        network = _network()
        original = _component("bus_1", v_nom=110.0)
        network.add_or_replace(original)
        replacement = _component("bus_1", v_nom=220.0)
        old = network.add_or_replace(replacement)
        assert old is original

    def test_replaced_component_is_retrievable(self, framework: Framework) -> None:
        network = _network()
        network.add_or_replace(_component("bus_1", v_nom=110.0))
        replacement = _component("bus_1", v_nom=220.0)
        network.add_or_replace(replacement)
        assert network.find_component(_key("bus_1")) is replacement

    def test_add_multiple_distinct_components(self, framework: Framework) -> None:
        network = _network()
        network.add_or_replace(_component("bus_1"))
        network.add_or_replace(_component("bus_2"))
        network.add_or_replace(_component("gen_1", "generator"))
        assert len(network.components) == 3


# ---------------------------------------------------------------------------
# remove_if_present
# ---------------------------------------------------------------------------


class TestRemoveIfPresent:
    def test_returns_removed_component(self, framework: Framework) -> None:
        network = _network()
        c = _component("bus_1")
        network.add_or_replace(c)
        removed = network.remove_if_present(_key("bus_1"))
        assert removed is c

    def test_component_absent_after_removal(self, framework: Framework) -> None:
        network = _network()
        network.add_or_replace(_component("bus_1"))
        network.remove_if_present(_key("bus_1"))
        assert network.find_component(_key("bus_1")) is None

    def test_returns_none_when_not_present(self, framework: Framework) -> None:
        network = _network()
        assert network.remove_if_present(_key("ghost")) is None

    def test_does_not_remove_different_type(self, framework: Framework) -> None:
        network = _network()
        network.add_or_replace(_component("alpha", "bus"))
        network.add_or_replace(_component("alpha", "generator"))
        network.remove_if_present(_key("alpha", "bus"))
        assert network.find_component(_key("alpha", "generator")) is not None


# ---------------------------------------------------------------------------
# get / list_components
# ---------------------------------------------------------------------------


class TestLookup:
    def test_get_hit(self, framework: Framework) -> None:
        network = _network()
        c = _component("bus_1")
        network.add_or_replace(c)
        assert network.find_component(_key("bus_1")) is c

    def test_get_miss(self, framework: Framework) -> None:
        network = _network()
        assert network.find_component(_key("bus_1")) is None

    def test_get_wrong_type_is_miss(self, framework: Framework) -> None:
        network = _network()
        network.add_or_replace(_component("bus_1", "bus"))
        assert network.find_component(_key("bus_1", "generator")) is None

    def test_list_components_returns_only_matching(self, framework: Framework) -> None:
        network = _network()
        network.add_or_replace(_component("bus_1", "bus"))
        network.add_or_replace(_component("bus_2", "bus"))
        network.add_or_replace(_component("gen_1", "generator"))
        buses = network.list_components("bus")
        assert len(buses) == 2
        assert all(c.component_type == "bus" for c in buses)

    def test_list_components_preserves_insertion_order(self, framework: Framework) -> None:
        network = _network()
        network.add_or_replace(_component("bus_2", "bus"))
        network.add_or_replace(_component("bus_1", "bus"))
        assert [c.name for c in network.list_components("bus")] == ["bus_2", "bus_1"]

    def test_list_components_empty_when_no_match(self, framework: Framework) -> None:
        network = _network()
        network.add_or_replace(_component("bus_1", "bus"))
        assert network.list_components("generator") == []

    def test_list_components_is_case_insensitive(self, framework: Framework) -> None:
        network = _network()
        network.add_or_replace(_component("bus_1", "Bus"))
        assert [c.name for c in network.list_components("BUS")] == ["bus_1"]
        assert [c.name for c in network.list_components("  bus  ")] == ["bus_1"]

    def test_list_components_matches_component_type_not_name(self, framework: Framework) -> None:
        """Regression test: list_components must filter on component_type, not on the
        component's own name — a component can happen to be named after a type."""
        network = _network()
        network.add_or_replace(_component("generator", "bus"))
        network.add_or_replace(_component("bus_1", "generator"))
        assert [c.name for c in network.list_components("bus")] == ["generator"]
        assert [c.name for c in network.list_components("generator")] == ["bus_1"]

    def test_list_components_accepts_component_type(self, framework: Framework) -> None:
        network = _network()
        network.add_or_replace(_component("bus_1", "bus"))
        component_type = ComponentType(name="bus", framework_name="test_fw", url_token="buses")
        assert [c.name for c in network.list_components(component_type)] == ["bus_1"]

    def test_list_components_component_type_wrong_framework_returns_empty(
        self, framework: Framework
    ) -> None:
        network = _network()
        network.add_or_replace(_component("bus_1", "bus"))
        component_type = ComponentType(name="bus", framework_name="other_fw", url_token="buses")
        assert network.list_components(component_type) == []

    def test_list_components_component_type_framework_name_is_normalised(
        self, framework: Framework
    ) -> None:
        network = _network()
        network.add_or_replace(_component("bus_1", "bus"))
        component_type = ComponentType(name="bus", framework_name="  Test_FW  ", url_token="buses")
        assert [c.name for c in network.list_components(component_type)] == ["bus_1"]

    def test_list_components_rejects_invalid_type(self, framework: Framework) -> None:
        network = _network()
        with pytest.raises(TypeError, match="must be str or ComponentType, not 123"):
            network.list_components(123)  # type: ignore[call-overload]
        with pytest.raises(TypeError, match="must be str or ComponentType, not None"):
            network.list_components(None)  # type: ignore[call-overload]
        with pytest.raises(TypeError, match="must be a ComponentModel subclass, not <class 'int'>"):
            network.list_components(int)  # type: ignore[type-var]


# ---------------------------------------------------------------------------
# Equality
# ---------------------------------------------------------------------------


class TestEquality:
    def test_equal_networks(self, framework: Framework) -> None:
        a = _network()
        b = _network()
        a.set_components([_component("bus_1")])
        b.set_components([_component("bus_1")])
        assert a == b

    def test_not_equal_different_name(self, framework: Framework) -> None:
        a = NetworkModel(name="a", framework_name="test_fw")
        b = NetworkModel(name="b", framework_name="test_fw")
        assert a != b

    def test_not_equal_different_components(self, framework: Framework) -> None:
        a = _network()
        b = _network()
        a.set_components([_component("bus_1")])
        b.set_components([_component("bus_2")])
        assert a != b

    def test_not_equal_to_non_network(self, framework: Framework) -> None:
        network = _network()
        other: object = "n"
        assert network != other

    def test_not_equal_different_component_count(self, framework: Framework) -> None:
        a = _network()
        b = _network()
        a.set_components([_component("bus_1")])
        assert a != b

    def test_not_equal_different_framework(self) -> None:
        """framework is part of a network's identity: two networks that agree on
        name and components but disagree on framework must not compare equal."""
        Framework.register(MockFramework("fw_a"))
        Framework.register(MockFramework("fw_b"))
        a = NetworkModel(name="n", framework_name="fw_a")
        b = NetworkModel(name="n", framework_name="fw_b")
        assert a != b

    def test_not_equal_different_project(self, framework: Framework) -> None:
        a = _network(project_name="acme")
        b = _network(project_name="other")
        assert a != b

    def test_not_equal_different_description(self, framework: Framework) -> None:
        a = NetworkModel(name="n", framework_name="test_fw", description="2030 pathways")
        b = NetworkModel(name="n", framework_name="test_fw", description="2040 pathways")
        assert a != b

    def test_not_equal_different_timesteps(self, framework: Framework) -> None:
        """timesteps are part of a network's identity: same name/framework/
        components but different timesteps must not compare equal."""
        a = NetworkModel(name="n", framework_name="test_fw", timesteps=("s0", "s1"))
        b = NetworkModel(name="n", framework_name="test_fw", timesteps=("s0", "s2"))
        assert a != b


# ---------------------------------------------------------------------------
# model_validator (dict-based construction via framework factory)
# ---------------------------------------------------------------------------


class TestModelValidator:
    def test_construction_without_components(self, framework: Framework) -> None:
        network = NetworkModel.model_validate({"name": "n", "framework_name": "test_fw"})
        assert network.components == ()

    def test_construction_with_components_dict(self, framework: Framework) -> None:
        payload = {
            "name": "n",
            "framework_name": "test_fw",
            "components": [
                {"name": "bus_1", "component_type": "bus"},
                {"name": "gen_1", "component_type": "generator"},
            ],
        }
        network = NetworkModel.model_validate(payload)
        assert len(network.components) == 2

    def test_component_dicts_built_via_factory(self, framework: Framework) -> None:
        payload = {
            "name": "n",
            "framework_name": "test_fw",
            "components": [{"name": "bus_1", "component_type": "bus", "v_nom": 110.0}],
        }
        network = NetworkModel.model_validate(payload)
        c = network.find_component(_key("bus_1", "bus"))
        assert c is not None

        metadata = c.model_extra
        assert metadata is not None
        assert metadata.get("v_nom") == 110.0

    def test_duplicate_components_in_dict_rejected(self, framework: Framework) -> None:
        payload = {
            "name": "n",
            "framework_name": "test_fw",
            "components": [
                {"name": "bus_1", "component_type": "bus"},
                {"name": "bus_1", "component_type": "bus"},
            ],
        }
        with pytest.raises((ValueError, ValidationError), match="duplicate"):
            NetworkModel.model_validate(payload)

    def test_prebuilt_component_objects_accepted(self, framework: Framework) -> None:
        c = _component("bus_1", "bus")
        payload = {"name": "n", "framework_name": "test_fw", "components": [c]}
        network = NetworkModel.model_validate(payload)
        assert network.find_component(_key("bus_1", "bus")) == c

    def test_scalar_input_raises_validation_error(self, framework: Framework) -> None:
        """A non-mapping input should surface as a pydantic ValidationError, not a
        raw TypeError from the ``"components" not in data`` membership test in the
        wrap validator."""
        with pytest.raises(ValidationError):
            NetworkModel.model_validate(123)

    def test_components_not_list_or_tuple_raises(self, framework: Framework) -> None:
        payload = {"name": "n", "framework_name": "test_fw", "components": "not-a-list"}
        with pytest.raises((TypeError, ValidationError)):
            NetworkModel.model_validate(payload)

    def test_invalid_component_entry_type_raises(self, framework: Framework) -> None:
        payload = {"name": "n", "framework_name": "test_fw", "components": [42]}
        with pytest.raises((TypeError, ValidationError)):
            NetworkModel.model_validate(payload)


# ---------------------------------------------------------------------------
# model_validator when the framework isn't registered (fallback factory)
# ---------------------------------------------------------------------------


class TestModelValidatorUnregisteredFramework:
    """No Framework is registered for "test_fw" in these tests (the `framework`
    fixture is never requested), so get_framework_or_fallback must fall back to
    ComponentModelFramework, which builds a plain ComponentModel from the raw
    dict rather than any framework-specific subclass/factory."""

    def test_builds_generic_component_model(self) -> None:
        network = _network(components=[{"name": "bus_1", "component_type": "bus"}])
        c = network.find_component(_key("bus_1", "bus"))
        assert c is not None
        assert type(c) is ComponentModel

    def test_extra_metadata_is_preserved(self) -> None:
        network = _network(components=[{"name": "bus_1", "component_type": "bus", "v_nom": 110.0}])
        c = network.find_component(_key("bus_1", "bus"))
        assert c is not None
        assert c.metadata == {"v_nom": 110.0}

    def test_multiple_components_of_different_types(self) -> None:
        network = _network(
            components=[
                {"name": "bus_1", "component_type": "bus"},
                {"name": "gen_1", "component_type": "generator"},
            ]
        )
        assert len(network.components) == 2

    def test_missing_name_raises(self) -> None:
        with pytest.raises((ValueError, ValidationError), match="name"):
            _network(components=[{"component_type": "bus"}])

    def test_non_string_name_raises(self) -> None:
        with pytest.raises((ValueError, ValidationError), match="name"):
            _network(components=[{"name": 123, "component_type": "bus"}])

    def test_missing_component_type_raises(self) -> None:
        with pytest.raises((ValueError, ValidationError), match="component_type"):
            _network(components=[{"name": "bus_1"}])

    def test_non_string_component_type_raises(self) -> None:
        with pytest.raises((ValueError, ValidationError), match="component_type"):
            _network(components=[{"name": "bus_1", "component_type": 123}])

    def test_registering_framework_later_does_not_change_existing_network(self) -> None:
        """Once components are built via the fallback, later registering a real
        Framework under the same name must not retroactively alter them."""
        network = _network(components=[{"name": "bus_1", "component_type": "bus"}])
        c_before = network.find_component(_key("bus_1", "bus"))

        Framework.register(MockFramework("test_fw"))

        c_after = network.find_component(_key("bus_1", "bus"))
        assert c_after is c_before
        assert type(c_after) is ComponentModel


# ---------------------------------------------------------------------------
# model_validator when a Framework's factory misbehaves
# ---------------------------------------------------------------------------


class _MisbehavingFramework(Framework):
    """A Framework whose factory violates its contract by not returning a
    ComponentModel -- exercises the defensive check in NetworkModel's
    dict-based construction path."""

    _name: str

    def __init__(self, name: str) -> None:
        self._name = name

    @property
    def name(self) -> str:
        return self._name

    def build_component(self, data: dict[str, Any]) -> ComponentModel:
        return {"not": "a ComponentModel"}  # type: ignore[return-value]

    def import_network(self, network: Any, *, name: str | None = None) -> NetworkModel:
        raise NotImplementedError("`import_network` not implemented")


class TestModelValidatorMisbehavingFramework:
    def test_factory_returning_non_component_model_raises(self) -> None:
        Framework.register(_MisbehavingFramework("bad_fw"))
        payload = {
            "name": "n",
            "framework_name": "bad_fw",
            "components": [{"name": "bus_1", "component_type": "bus"}],
        }
        with pytest.raises((TypeError, ValidationError), match="must return ComponentModel"):
            NetworkModel.model_validate(payload)


# ---------------------------------------------------------------------------
# Round-trip
# ---------------------------------------------------------------------------


class TestRoundTrip:
    def test_dump_and_reload(self, framework: Framework) -> None:
        network = _network()
        network.set_components(
            [
                _component("bus_1", "bus", v_nom=110.0),
                _component("gen_1", "generator", p_nom=200.0),
            ]
        )
        dumped = network.model_dump()
        restored = NetworkModel.model_validate(dumped)
        assert restored == network

    def test_dump_includes_components(self, framework: Framework) -> None:
        network = _network()
        network.set_components([_component("bus_1")])
        dumped = network.model_dump()
        assert "components" in dumped
        assert len(dumped["components"]) == 1

    def test_dump_and_reload_preserves_timesteps(self, framework: Framework) -> None:
        network = NetworkModel(
            name="n",
            framework_name="test_fw",
            timesteps=("2024-01-01T00:00:00", "2024-01-01T01:00:00"),
        )
        restored = NetworkModel.model_validate(network.model_dump())
        assert restored == network
        assert restored.timesteps == ("2024-01-01T00:00:00", "2024-01-01T01:00:00")


# ---------------------------------------------------------------------------
# Network-level metadata
# ---------------------------------------------------------------------------


class TestMetadata:
    """The network-level values a solve produces — the objective and its like —
    held by the same rule a component holds its scalars by."""

    def test_metadata_survives_a_round_trip(self, framework: Framework) -> None:
        network = _network(metadata={"objective": 1234.5, "solver": "highs"})

        restored = NetworkModel.model_validate(network.model_dump())

        assert restored.metadata == {"objective": 1234.5, "solver": "highs"}

    def test_a_series_is_refused_as_a_metadata_value(self, framework: Framework) -> None:
        # The same rule a component holds: a year of hourly values is a parameter,
        # not metadata.
        with pytest.raises(ValidationError):
            _network(metadata={"objective": [1.0, 2.0]})

    def test_metadata_keys_are_written_in_order(self, framework: Framework) -> None:
        first = _network(metadata={"solver": "highs", "objective": 1.0})
        second = _network(metadata={"objective": 1.0, "solver": "highs"})

        assert first.model_dump_json(indent=2) == second.model_dump_json(indent=2)


# ---------------------------------------------------------------------------
# clear_results
# ---------------------------------------------------------------------------


def _parameter_type(name: str, *, is_output: bool) -> ParameterType:
    return ParameterType(
        name=name,
        framework_name="solving_fw",
        value_type=ValueType.FLOAT,
        series_support=SeriesSupport.OPTIONAL,
        display_name=name,
        is_output_field=is_output,
    )


class SolvingFramework(MockFramework):
    """Declares one component type whose ``p`` is an output and whose ``p_max_pu``
    is not, which is the only thing clear_results needs to tell them apart."""

    @property
    def component_types(self) -> tuple[ComponentType, ...]:
        return (
            ComponentType(
                name="generator",
                framework_name=self._name,
                url_token="generators",
                parameter_types=(
                    _parameter_type("p", is_output=True),
                    _parameter_type("p_max_pu", is_output=False),
                ),
            ),
        )


@pytest.fixture()
def solving_framework() -> Framework:
    return Framework.register(SolvingFramework("solving_fw"))


def _solved_network() -> NetworkModel:
    network = NetworkModel(name="n", framework_name="solving_fw", timesteps=("t1", "t2"))
    generator = ComponentModel(name="gas", component_type="generator")
    network.add_or_replace(generator)
    capable = frozenset({"p", "p_max_pu"})
    generator.set_parameter(Parameter(attribute="p_max_pu", values=(0.1, 0.2)), capable=capable)
    generator.set_parameter(Parameter(attribute="p", values=(5.0, 6.0)), capable=capable)
    network.status = NetworkStatus.SUCCEEDED
    return network


def _attributes_of(network: NetworkModel) -> set[str]:
    return {parameter.attribute for parameter in network.parameters}


def _generator_carrying_an_output() -> ComponentModel:
    generator = ComponentModel(name="gas", component_type="generator")
    capable = frozenset({"p", "p_max_pu"})
    generator.set_parameter(Parameter(attribute="p_max_pu", values=(0.1, 0.2)), capable=capable)
    generator.set_parameter(Parameter(attribute="p", values=(5.0, 6.0)), capable=capable)
    return generator


def _network_holding(representation: str) -> NetworkModel:
    """Never solved, and holding the output through an edit the model does not see.

    Every route that attaches a component now drops its outputs, so the output has to
    arrive after the component is attached.
    """
    network = NetworkModel(name="n", framework_name="solving_fw", timesteps=("t1", "t2"))
    network.add_or_replace(ComponentModel(name="gas", component_type="generator"))
    held = network.find_component(_key("gas", "generator"))
    assert held is not None
    capable = frozenset({"p", "p_max_pu"})
    if representation == "extra":
        held.p_max_pu = 0.1
        held.p = 5.0
        return network
    kind = ValueKind.SERIES if representation == "series" else ValueKind.CONSTANT
    values = (0.1, 0.2) if kind is ValueKind.SERIES else (0.1,)
    held.set_parameter(
        Parameter(attribute="p_max_pu", value_kind=kind, values=values), capable=capable
    )
    held.set_parameter(
        Parameter(attribute="p", value_kind=kind, values=(5.0, 6.0) if values[1:] else (5.0,)),
        capable=capable,
    )
    return network


def _document_claiming_it_never_ran() -> dict[str, Any]:
    document = _solved_network().model_dump(mode="json")
    document["status"] = NetworkStatus.NOT_RUN.value
    document["metadata"] = {}
    return document


class TestClearResults:
    def test_an_output_parameter_is_dropped(self, solving_framework: Framework) -> None:
        network = _solved_network()

        network.clear_results()

        assert "p" not in _attributes_of(network)

    def test_an_input_parameter_is_kept(self, solving_framework: Framework) -> None:
        network = _solved_network()

        network.clear_results()

        assert "p_max_pu" in _attributes_of(network)

    def test_the_status_goes_back_to_not_run(self, solving_framework: Framework) -> None:
        network = _solved_network()

        network.clear_results()

        assert network.status is NetworkStatus.NOT_RUN

    def test_the_network_level_metadata_goes_with_them(self, solving_framework: Framework) -> None:
        network = _solved_network()
        network.metadata = {"objective": 1234.5}

        network.clear_results()

        assert network.metadata == {}

    def test_clearing_a_network_that_never_ran_changes_nothing(
        self, solving_framework: Framework
    ) -> None:
        network = NetworkModel(name="n", framework_name="solving_fw", timesteps=("t1", "t2"))
        network.add_or_replace(ComponentModel(name="gas", component_type="generator"))
        before = network.model_dump_json(indent=2)

        network.clear_results()

        assert network.model_dump_json(indent=2) == before

    def test_adding_a_component_clears_the_results(self, solving_framework: Framework) -> None:
        network = _solved_network()

        network.add_or_replace(ComponentModel(name="wind", component_type="generator"))

        assert "p" not in _attributes_of(network)
        assert network.status is NetworkStatus.NOT_RUN

    def test_removing_a_component_clears_the_results(self, solving_framework: Framework) -> None:
        network = _solved_network()
        network.add_or_replace(ComponentModel(name="wind", component_type="generator"))
        network.status = NetworkStatus.SUCCEEDED

        network.remove_if_present(_key("wind", "generator"))

        assert network.status is NetworkStatus.NOT_RUN

    def test_setting_the_components_clears_the_results(self, solving_framework: Framework) -> None:
        """The largest edit of the three: without this a stored network reports the
        previous solve against components it never saw."""
        network = _solved_network()
        network.metadata = {"objective": 1234.5}

        network.set_components([ComponentModel(name="wind", component_type="generator")])

        assert network.status is NetworkStatus.NOT_RUN
        assert network.metadata == {}

    def test_setting_the_components_walks_them_once(self, solving_framework: Framework) -> None:
        # The walk is what the early return exists to avoid, so a bulk replacement must
        # not pay for it twice.
        walks = 0

        class _Counting(NetworkModel):
            def _drop_every_output(self) -> None:
                nonlocal walks
                walks += 1
                super()._drop_every_output()

        network = _Counting(name="n", framework_name="solving_fw", timesteps=("t1", "t2"))
        network.status = NetworkStatus.SUCCEEDED
        network.metadata = {"objective": 1234.5}

        network.set_components([ComponentModel(name="gas", component_type="generator")])

        assert walks == 1
        assert network.status is NetworkStatus.NOT_RUN
        assert network.metadata == {}

    def test_reading_a_solved_network_back_keeps_its_results(
        self, solving_framework: Framework
    ) -> None:
        """Deserialization builds the components too, and rebuilding a stored network
        is not an edit."""
        solved = _solved_network()

        read = NetworkModel.model_validate_json(solved.model_dump_json())

        assert read.status is NetworkStatus.SUCCEEDED
        assert "p" in _attributes_of(read)

    def test_an_arriving_component_leaves_its_outputs_behind(
        self, solving_framework: Framework
    ) -> None:
        network = NetworkModel(name="n", framework_name="solving_fw", timesteps=("t1", "t2"))

        network.add_or_replace(_generator_carrying_an_output())

        assert _attributes_of(network) == {"p_max_pu"}

    def test_components_set_at_once_leave_their_outputs_behind(
        self, solving_framework: Framework
    ) -> None:
        network = NetworkModel(name="n", framework_name="solving_fw", timesteps=("t1", "t2"))

        network.set_components([_generator_carrying_an_output()])

        assert _attributes_of(network) == {"p_max_pu"}

    def test_reading_a_document_that_claims_it_never_ran_drops_its_outputs(
        self, solving_framework: Framework
    ) -> None:
        read = NetworkModel.model_validate(_document_claiming_it_never_ran())

        assert _attributes_of(read) == {"p_max_pu"}

    def test_an_output_kept_as_an_extra_goes_when_the_edit_is_declared(
        self, solving_framework: Framework
    ) -> None:
        # A generic ComponentModel allows an extra, and an extra is not a parameter,
        # so remove_parameter never reaches it.
        network = NetworkModel(name="n", framework_name="solving_fw", timesteps=("t1", "t2"))
        network.add_or_replace(ComponentModel(name="gas", component_type="generator"))
        held = network.find_component(_key("gas", "generator"))
        assert held is not None
        held.p = 5.0

        network.clear_results_including(held)

        assert held.model_extra == {}

    def test_an_input_kept_as_an_extra_stays(self, solving_framework: Framework) -> None:
        network = NetworkModel(name="n", framework_name="solving_fw", timesteps=("t1", "t2"))
        network.add_or_replace(ComponentModel(name="gas", component_type="generator"))
        held = network.find_component(_key("gas", "generator"))
        assert held is not None
        held.p_max_pu = 0.5

        network.clear_results_including(held)

        assert held.model_extra == {"p_max_pu": 0.5}

    def test_an_output_set_in_place_goes_when_the_edit_is_declared(
        self, solving_framework: Framework
    ) -> None:
        # A constant is not a series, so series capability never barred this write.
        network = NetworkModel(name="n", framework_name="solving_fw", timesteps=("t1", "t2"))
        network.add_or_replace(ComponentModel(name="gas", component_type="generator"))
        held = network.find_component(_key("gas", "generator"))
        assert held is not None
        capable = frozenset({"p_max_pu"})
        held.set_parameter(Parameter(attribute="p_max_pu", values=(0.1, 0.2)), capable=capable)
        held.set_parameter(
            Parameter(attribute="p", value_kind=ValueKind.CONSTANT, values=(5.0,)), capable=capable
        )

        network.clear_results_including(held)

        assert _attributes_of(network) == {"p_max_pu"}


# ---------------------------------------------------------------------------
# Status
# ---------------------------------------------------------------------------


class TestStatus:
    def test_status_survives_a_round_trip(self, framework: Framework) -> None:
        network = _network()
        network.status = NetworkStatus.SUCCEEDED
        restored = NetworkModel.model_validate(network.model_dump())
        assert restored.status is NetworkStatus.SUCCEEDED

    def test_infeasible_is_spelt_as_the_failure_reason_spells_it(self) -> None:
        assert NetworkStatus.INFEASIBLE.value == FailureReason.INFEASIBLE.value


# ---------------------------------------------------------------------------
# Deterministic serialisation
# ---------------------------------------------------------------------------


class TestDeterministicSerialisation:
    """The same content gives the same bytes, whatever order the network was
    assembled in."""

    def test_component_order_does_not_change_the_json(self, framework: Framework) -> None:
        first, second = _network(), _network()
        first.set_components([_component("bus_1"), _component("bus_2")])
        second.set_components([_component("bus_2"), _component("bus_1")])
        assert first.model_dump_json(indent=2) == second.model_dump_json(indent=2)

    def test_component_type_orders_before_name(self, framework: Framework) -> None:
        first, second = _network(), _network()
        first.set_components([_component("a", "generator"), _component("z", "bus")])
        second.set_components([_component("z", "bus"), _component("a", "generator")])
        assert first.model_dump_json(indent=2) == second.model_dump_json(indent=2)

    def test_metadata_order_does_not_change_the_json(self, framework: Framework) -> None:
        first, second = _network(), _network()
        first.set_components([_component("bus_1", "bus", v_nom=110.0, carrier="AC")])
        second.set_components([_component("bus_1", "bus", carrier="AC", v_nom=110.0)])
        assert first.model_dump_json(indent=2) == second.model_dump_json(indent=2)

    def test_timesteps_keep_their_given_order(self, framework: Framework) -> None:
        # The time axis, not a set: sorting it would silently re-index every series.
        network = _network(timesteps=("2024-01-02T00:00:00", "2024-01-01T00:00:00"))
        assert network.timesteps == ("2024-01-02T00:00:00", "2024-01-01T00:00:00")


def _with_timesteps(timesteps: object) -> NetworkModel:
    """Build a network from a raw timestep sequence via the validation path.

    Timesteps are canonicalised from heterogeneous inputs (datetimes,
    ints, strings, a pandas Index), so tests feed raw input through
    ``model_validate`` — the same path the importer/deserializer takes — rather
    than the statically-typed constructor.
    """
    return NetworkModel.model_validate(
        {"name": "n", "framework_name": "test_fw", "timesteps": timesteps}
    )


class TestTimesteps:
    """Timestep policy on NetworkModel

    Timesteps are ordered opaque strings: source order preserved, canonicalised by
    type, uniqueness enforced after conversion. Canonicalisation is duck-typed so
    tz_ps_models stays free of pandas/pypsa.
    """

    def test_source_order_preserved(self) -> None:
        # source order preserved, never sorted.
        assert _with_timesteps(["c", "a", "b"]).timesteps == ("c", "a", "b")

    def test_empty_default(self) -> None:
        # a network with no timesteps defaults to the empty tuple.
        assert NetworkModel(name="n", framework_name="test_fw").timesteps == ()

    def test_datetime_canonicalised_to_isoformat(self) -> None:
        # a datetime-like timestep -> its isoformat() (duck-typed, no pandas).
        ts = datetime(2024, 1, 1, 0, 0)
        assert _with_timesteps([ts]).timesteps == (ts.isoformat(),)

    def test_now_string_kept_verbatim(self) -> None:
        # PyPSA's default "now" string is kept verbatim.
        assert _with_timesteps(["now"]).timesteps == ("now",)

    def test_numeric_timestep_via_str(self) -> None:
        # other scalar timesteps are converted via str().
        assert _with_timesteps([1, 2, 3]).timesteps == ("1", "2", "3")

    def test_integer_valued_float_normalises_to_int_form(self) -> None:
        # 1.0 and 1 are the same value: both canonicalise to "1" (not "1.0"), so a
        # series built from either representation aligns to the same timestep.
        assert _with_timesteps([1.0, 2.0]).timesteps == ("1", "2")

    def test_int_and_integer_valued_float_collide(self) -> None:
        # same value via different representations -> same canonical string -> reject.
        with pytest.raises(ValidationError, match="not unique after canonicalisation"):
            _with_timesteps([1, 1.0])

    def test_non_integer_float_kept_as_str(self) -> None:
        assert _with_timesteps([1.5]).timesteps == ("1.5",)

    def test_post_construction_assignment_canonicalises(self) -> None:
        # validate_assignment reruns the canonicaliser on assignment; pinned here
        # as the baseline before the store adds a __setattr__ guard on this path.
        network = NetworkModel(name="n", framework_name="test_fw")
        network.timesteps = [1, 2, 3]  # type: ignore[assignment]
        assert network.timesteps == ("1", "2", "3")

    def test_pandas_datetimeindex_input(self) -> None:
        # the production input: PyPSA hands a pandas DatetimeIndex whose Timestamps
        # expose isoformat(), so they canonicalise to isoformat strings.
        pd = pytest.importorskip("pandas")
        idx = pd.date_range("2024-01-01", periods=3, freq="h")
        assert _with_timesteps(idx).timesteps == (
            "2024-01-01T00:00:00",
            "2024-01-01T01:00:00",
            "2024-01-01T02:00:00",
        )

    def test_post_conversion_collision_rejected(self) -> None:
        # 1 and "1" both canonicalise to "1" -> rejected after conversion.
        with pytest.raises(ValidationError, match="not unique after canonicalisation"):
            _with_timesteps([1, "1"])

    def test_multiindex_timesteps_rejected(self) -> None:
        # tuple (MultiIndex) timesteps are rejected with a clear error.
        with pytest.raises(ValidationError, match="MultiIndex"):
            _with_timesteps([("2024", "a"), ("2024", "b")])

    def test_mapping_rejected(self) -> None:
        # a mapping would silently reduce to its keys -> reject.
        with pytest.raises(ValidationError, match="not a mapping"):
            _with_timesteps({"a": 1, "b": 2})

    def test_set_rejected(self) -> None:
        # a set has no source order to preserve -> reject.
        with pytest.raises(ValidationError, match="not a set"):
            _with_timesteps({"a", "b", "c"})

    def test_bytearray_rejected(self) -> None:
        # a bytearray is a byte blob, not a sequence of timesteps -> reject.
        with pytest.raises(ValidationError, match="not a string"):
            _with_timesteps(bytearray(b"ab"))

    def test_none_timestep_rejected(self) -> None:
        # a None timestep must not become the literal string "None".
        with pytest.raises(ValidationError, match="must not be None"):
            _with_timesteps(["a", None])

    def test_timestep_with_unusable_isoformat_rejected(self) -> None:
        # an isoformat that needs args (e.g. the datetime class) -> clean reject.
        with pytest.raises(ValidationError, match="isoformat"):
            _with_timesteps([datetime])

    def test_nested_list_timestep_rejected(self) -> None:
        # a structured (non-scalar) timestep must not be stringified to its repr.
        with pytest.raises(ValidationError, match="not a scalar"):
            _with_timesteps([["a"]])

    def test_nested_dict_timestep_rejected(self) -> None:
        with pytest.raises(ValidationError, match="not a scalar"):
            _with_timesteps([{"period": 1}])

    def test_nested_set_timestep_rejected(self) -> None:
        with pytest.raises(ValidationError, match="not a scalar"):
            _with_timesteps([{"a", "b"}])

    def test_timesteps_dump_as_list(self) -> None:
        # python-mode dump is a list; json-mode is a JSON array.
        network = _with_timesteps(["a", "b", "c"])
        dumped = network.model_dump()
        assert dumped["timesteps"] == ["a", "b", "c"]
        assert isinstance(dumped["timesteps"], list)
        assert '"timesteps":["a","b","c"]' in network.model_dump_json().replace(" ", "")


class _Bus(ComponentModel):
    component_type: Literal["Bus"] = "Bus"


class _Line(ComponentModel):
    component_type: Literal["Line"] = "Line"


class TestLookupByClass:
    def _network(self) -> NetworkModel:
        network = NetworkModel(name="n", framework_name="pypsa")
        network.set_components([_Bus(name="b1"), _Bus(name="b2"), _Line(name="l1")])
        return network

    def test_find_component_of_class_returns_the_typed_component(self) -> None:
        found = self._network().find_component_of_class(_Bus, "b1")
        assert isinstance(found, _Bus)
        assert found.name == "b1"

    def test_find_component_of_class_returns_none_when_absent(self) -> None:
        assert self._network().find_component_of_class(_Bus, "nope") is None

    def test_get_by_key_still_works(self) -> None:
        found = self._network().find_component(ComponentKey(name="b1", component_type="Bus"))
        assert found is not None and found.name == "b1"

    def test_find_component_of_class_returns_none_when_stored_as_a_different_class(self) -> None:
        network = NetworkModel(name="n", framework_name="pypsa")
        network.set_components([ComponentModel(name="b1", component_type="Bus")])
        assert network.find_component_of_class(_Bus, "b1") is None
        assert network.find_component(ComponentKey(name="b1", component_type="Bus")) is not None

    def test_only_the_string_form_finds_a_case_variant_type(self) -> None:
        network = NetworkModel(name="n", framework_name="pypsa")
        network.set_components([ComponentModel(name="z1", component_type="bus")])
        assert [c.name for c in network.list_components("Bus")] == ["z1"]
        assert network.list_components(_Bus) == []
        assert network.find_component_of_class(_Bus, "z1") is None
        assert network.find_component(ComponentKey(name="z1", component_type="bus")) is not None

    def test_find_component_of_class_returns_none_when_the_name_belongs_to_another_type(
        self,
    ) -> None:
        network = NetworkModel(name="n", framework_name="pypsa")
        network.set_components([_Line(name="z1")])
        assert network.find_component_of_class(_Bus, "z1") is None
        assert network.find_component_of_class(_Line, "z1") is not None

    def test_list_components_returns_only_that_class_in_insertion_order(self) -> None:
        assert [c.name for c in self._network().list_components(_Bus)] == ["b1", "b2"]

    def test_list_components_by_string_still_works(self) -> None:
        assert [c.name for c in self._network().list_components("Bus")] == ["b1", "b2"]

    def test_list_components_skips_one_stored_as_a_plain_component_model(self) -> None:
        network = NetworkModel(name="n", framework_name="pypsa")
        network.set_components([_Bus(name="b1"), ComponentModel(name="b2", component_type="Bus")])
        assert [c.name for c in network.list_components(_Bus)] == ["b1"]
        assert [c.name for c in network.list_components("Bus")] == ["b1", "b2"]

    def test_list_components_for_a_class_with_no_components(self) -> None:
        network = NetworkModel(name="n", framework_name="pypsa")
        network.set_components([_Bus(name="b1")])
        assert network.list_components(_Line) == []

    def test_list_components_rejects_a_class_that_is_not_a_component_model(self) -> None:
        with pytest.raises(TypeError, match="must be a ComponentModel subclass, not <class 'int'>"):
            self._network().list_components(int)  # type: ignore[type-var]

    def test_find_component_of_class_rejects_a_class_that_is_not_a_component_model(self) -> None:
        with pytest.raises(TypeError, match="must be a ComponentModel subclass, not <class 'int'>"):
            self._network().find_component_of_class(int, "x")  # type: ignore[type-var]


class _BusOnlyFramework(MockFramework):
    @property
    def component_types(self) -> tuple[ComponentType, ...]:
        return (ComponentType(name="Bus", framework_name=self.name, url_token="buses"),)


class TestClassLookupVerifiesTheComponentType:
    def _network(self) -> NetworkModel:
        Framework.register(_BusOnlyFramework("bus_fw"))
        network = NetworkModel(name="n", framework_name="bus_fw")
        network.set_components([_Bus(name="b1")])
        return network

    def test_get_accepts_a_declared_class(self) -> None:
        found = self._network().find_component_of_class(_Bus, "b1")
        assert found is not None and found.name == "b1"

    def test_get_rejects_an_undeclared_class(self) -> None:
        with pytest.raises(ValueError, match="Invalid component type Line"):
            self._network().find_component_of_class(_Line, "l1")

    def test_list_components_rejects_an_undeclared_class(self) -> None:
        with pytest.raises(ValueError, match="Invalid component type Line"):
            self._network().list_components(_Line)

    def test_an_unregistered_framework_answers_without_raising(self) -> None:
        network = NetworkModel(name="n", framework_name="not_registered_fw")
        network.set_components([_Bus(name="b1")])
        assert network.list_components(_Line) == []
        assert network.find_component_of_class(_Line, "l1") is None


class TestValidateComponentType:
    def test_accepts_a_declared_type(self) -> None:
        Framework.register(_BusOnlyFramework("bus_fw"))
        NetworkModel(name="n", framework_name="bus_fw").validate_component_type("Bus")

    def test_rejects_an_undeclared_type(self) -> None:
        Framework.register(_BusOnlyFramework("bus_fw"))
        network = NetworkModel(name="n", framework_name="bus_fw")
        with pytest.raises(ValueError, match="Invalid component type Line"):
            network.validate_component_type("Line")

    def test_an_unregistered_framework_accepts_any_type(self) -> None:
        NetworkModel(name="n", framework_name="not_registered_fw").validate_component_type("Line")


class _SeriesComponent(ComponentModel):
    series_fields = frozenset({"p_max_pu"})


@pytest.mark.parametrize(
    ("count", "valid"),
    [(3, True), (5, False), (1, False)],
)
def test_a_series_must_hold_one_value_per_timestep(
    framework: Framework, count: int, valid: bool
) -> None:
    from tz_ps_models.errors import InvalidNetworkValuesError

    network = _network(timesteps=("2025", "2030", "2035"))
    component = _SeriesComponent(name="g1", component_type="bus")
    component.p_max_pu = tuple(0.5 for _ in range(count))
    network.add_or_replace(component)

    if valid:
        network.validate_values()
        return
    with pytest.raises(InvalidNetworkValuesError) as raised:
        network.validate_values()
    (problem,) = raised.value.problems
    assert problem.location == "bus.g1.p_max_pu"
    assert str(count) in problem.message and "3" in problem.message


def test_validation_is_explicit_so_a_network_can_be_built_in_any_order(
    framework: Framework,
) -> None:
    from tz_ps_models.errors import InvalidNetworkValuesError

    network = _network()
    component = _SeriesComponent(name="g1", component_type="bus")
    component.p_max_pu = (0.5, 0.5, 0.5)
    # Attaching before the timesteps exist is accepted: the component has no way
    # to know them, so requiring them first would force a build order.
    network.add_or_replace(component)

    with pytest.raises(InvalidNetworkValuesError, match="3 values.*0 timesteps"):
        network.validate_values()

    network.timesteps = ("2025", "2030", "2035")
    network.validate_values()


def test_a_constant_holds_one_value_whatever_the_timestep_count(framework: Framework) -> None:
    from tz_ps_models.parameter import Parameter, ValueKind

    network = _network(timesteps=("2025", "2030", "2035"))
    component = _SeriesComponent(name="g1", component_type="bus")
    component.set_parameter(
        Parameter(attribute="p_max_pu", value_kind=ValueKind.CONSTANT, values=(30.0,))
    )
    network.add_or_replace(component)

    # One value against three timesteps is correct for a constant: it does not
    # vary, so it is not padded out to a series of identical values.
    network.validate_values()

    held = component.find_parameter("p_max_pu")
    assert held is not None
    assert held.value_kind is ValueKind.CONSTANT
    assert held.values == (30.0,)


def test_a_kind_the_framework_contradicts_is_refused() -> None:
    # A constant on an attribute the framework says *must* vary loses the axis, and
    # `SeriesSupport.REQUIRED` is what says that. `OPTIONAL` means either kind is
    # legal, which is no opinion to contradict.
    from tz_ps_models.component import ComponentType
    from tz_ps_models.errors import InvalidNetworkValuesError
    from tz_ps_models.parameter import ValueKind

    class _KindFramework(Framework):
        @property
        def name(self) -> str:
            return "kind_fw"

        @property
        def component_types(self) -> tuple[ComponentType, ...]:
            return (
                ComponentType(
                    name="bus",
                    framework_name="kind_fw",
                    url_token="buses",
                    parameter_types=(
                        ParameterType(
                            name="varies",
                            framework_name="kind_fw",
                            value_type=ValueType.FLOAT,
                            display_name="varies",
                            is_output_field=False,
                            series_support=SeriesSupport.REQUIRED,
                        ),
                        ParameterType(
                            name="fixed",
                            framework_name="kind_fw",
                            value_type=ValueType.FLOAT,
                            display_name="fixed",
                            series_support=SeriesSupport.NONE,
                            is_output_field=False,
                        ),
                    ),
                ),
            )

        def build_component(self, data: dict[str, Any]) -> ComponentModel:
            return ComponentModel(**data)

        def import_network(self, network: Any, *, name: str | None = None) -> NetworkModel:
            raise NotImplementedError

    Framework.register(_KindFramework())
    network = NetworkModel(name="n", framework_name="kind_fw", timesteps=("a", "b"))
    component = ComponentModel(name="b1", component_type="bus")
    component.set_parameter(
        Parameter(attribute="varies", value_kind=ValueKind.CONSTANT, values=(1.0,)),
        check_capability=False,
    )
    network.add_or_replace(component)

    with pytest.raises(InvalidNetworkValuesError, match="varies"):
        network.validate_values()


def test_an_attribute_the_framework_does_not_declare_is_left_alone(
    framework: Framework,
) -> None:
    # A framework that says nothing about an attribute cannot contradict it.
    from tz_ps_models.parameter import Parameter, ValueKind

    network = _network(timesteps=("a", "b"))
    component = ComponentModel(name="b1", component_type="bus")
    component.set_parameter(
        Parameter(attribute="unheard_of", value_kind=ValueKind.CONSTANT, values=(1.0,)),
        check_capability=False,
    )
    network.add_or_replace(component)

    network.validate_values()


def test_a_stated_value_is_found_whatever_case_it_is_asked_for() -> None:
    # `NetworkModel.find_value` reads under the spelling the component actually
    # holds, so a caller asking in another case would otherwise find nothing held and
    # be answered None instead of the stated value.
    from tz_ps_models.component import ComponentType
    from tz_ps_models.parameter import ParameterType, ValueType

    class _CaseFramework(Framework):
        @property
        def name(self) -> str:
            return "case_fw"

        @property
        def component_types(self) -> tuple[ComponentType, ...]:
            return (
                ComponentType(
                    name="bus",
                    framework_name="case_fw",
                    url_token="buses",
                    parameter_types=(
                        ParameterType(
                            name="AvailabilityFactor",
                            framework_name="case_fw",
                            value_type=ValueType.FLOAT,
                            display_name="AvailabilityFactor",
                            is_output_field=False,
                        ),
                    ),
                ),
            )

        def build_component(self, data: dict[str, Any]) -> ComponentModel:
            return ComponentModel(**data)

        def import_network(self, network: Any, *, name: str | None = None) -> NetworkModel:
            raise NotImplementedError

    Framework.register(_CaseFramework())
    network = NetworkModel(name="n", framework_name="case_fw")
    component = ComponentModel(name="b1", component_type="bus")
    component.AvailabilityFactor = 0.85
    network.add_or_replace(component)

    for spelling in ("AvailabilityFactor", "availabilityfactor", "AVAILABILITYFACTOR"):
        assert network.find_value(_key("b1"), spelling) == 0.85

    # And an attribute it states nothing for reads as None.
    assert network.find_value(_key("b1"), "unstated") is None


# ---------------------------------------------------------------------------
# document_without_results
# ---------------------------------------------------------------------------


def _attributes_in(document: dict[str, Any]) -> set[str]:
    return {parameter["attribute"] for parameter in document["parameters"]}


class TestDocumentWithoutResults:
    def test_it_gives_what_clear_results_gives(self, solving_framework: Framework) -> None:
        solved = _solved_network()
        solved.metadata = {"objective": 1234.5}
        cleared = _solved_network()
        cleared.metadata = {"objective": 1234.5}
        cleared.clear_results()

        document = document_without_results(solved.model_dump(mode="json"))

        assert document == cleared.model_dump(mode="json")

    def test_it_gives_what_clear_results_gives_for_a_document_that_claims_it_never_ran(
        self, solving_framework: Framework
    ) -> None:
        given = _document_claiming_it_never_ran()
        cleared = NetworkModel.model_validate(given)
        cleared.clear_results()

        assert document_without_results(given) == cleared.model_dump(mode="json")

    def test_an_output_parameter_goes(self, solving_framework: Framework) -> None:
        document = document_without_results(_solved_network().model_dump(mode="json"))

        assert "p" not in _attributes_in(document)

    @pytest.mark.parametrize("refused", [123, 0, "", False, None, {"a": 1}])
    def test_a_parameters_field_that_is_not_a_list_is_refused(
        self, refused: object, solving_framework: Framework
    ) -> None:
        document = _solved_network().model_dump(mode="json")
        document["parameters"] = refused

        with pytest.raises(MalformedParameterError):
            document_without_results(document)

    @pytest.mark.parametrize("missing", ["component_type", "component_name"])
    def test_a_parameter_entry_missing_its_identity_is_refused(
        self, missing: str, solving_framework: Framework
    ) -> None:
        # The two keys NetworkModel._restore_parameters requires, and no more: the
        # component checks the rest when a model reads the document.
        document = _solved_network().model_dump(mode="json")
        entry = {key: value for key, value in document["parameters"][0].items() if key != missing}
        document["parameters"] = [entry]

        with pytest.raises(MalformedParameterError, match=missing):
            document_without_results(document)

    def test_a_document_holding_no_parameters_field_is_read_as_empty(
        self, solving_framework: Framework
    ) -> None:
        document = _solved_network().model_dump(mode="json")
        del document["parameters"]

        assert document_without_results(document)["parameters"] == []

    def test_an_output_a_component_holds_as_an_extra_goes(
        self, solving_framework: Framework
    ) -> None:
        document = _network_holding("extra").model_dump(mode="json")
        assert document["components"][0]["p"] == 5.0

        cleared = document_without_results(document)

        assert "p" not in cleared["components"][0]
        assert cleared["components"][0]["p_max_pu"] == 0.1

    @pytest.mark.parametrize("representation", ["series", "constant", "extra"])
    def test_the_two_paths_agree_however_the_component_carries_the_output(
        self, representation: str, solving_framework: Framework
    ) -> None:
        # One case per way a component can carry a value, rather than per way we
        # happened to think of. Every round of review so far found one more.
        cleared = _network_holding(representation)
        cleared.status = NetworkStatus.SUCCEEDED
        cleared.clear_results()

        given = _network_holding(representation).model_dump(mode="json")

        document = document_without_results(given)

        assert document == cleared.model_dump(mode="json")

    def test_a_parameter_entry_that_is_not_a_mapping_is_refused(
        self, solving_framework: Framework
    ) -> None:
        document = _solved_network().model_dump(mode="json")
        document["parameters"] = [*document["parameters"], "not-a-mapping"]

        with pytest.raises(MalformedParameterError, match="not-a-mapping"):
            document_without_results(document)

    def test_an_input_parameter_stays(self, solving_framework: Framework) -> None:
        document = document_without_results(_solved_network().model_dump(mode="json"))

        assert "p_max_pu" in _attributes_in(document)

    def test_the_status_goes_back_to_not_run(self, solving_framework: Framework) -> None:
        document = document_without_results(_solved_network().model_dump(mode="json"))

        assert document["status"] == NetworkStatus.NOT_RUN.value

    def test_the_network_level_metadata_goes_with_them(self, solving_framework: Framework) -> None:
        solved = _solved_network()
        solved.metadata = {"objective": 1234.5}

        document = document_without_results(solved.model_dump(mode="json"))

        assert document["metadata"] == {}

    def test_an_unregistered_framework_keeps_every_parameter(self) -> None:
        # No solving_framework fixture here, so the registry holds no framework at all.
        document = document_without_results(_solved_network().model_dump(mode="json"))

        assert _attributes_in(document) == {"p", "p_max_pu"}

    def test_the_document_it_is_given_does_not_change(self, solving_framework: Framework) -> None:
        given = _solved_network().model_dump(mode="json")
        before = deepcopy(given)

        document_without_results(given)

        assert given == before


# ---------------------------------------------------------------------------
# list_output_parameters
# ---------------------------------------------------------------------------


class TestListOutputParameters:
    def test_it_answers_the_output_parameters(self, solving_framework: Framework) -> None:
        found = list_output_parameters(_solved_network().model_dump(mode="json"))

        assert {parameter["attribute"] for parameter in found} == {"p"}

    def test_it_is_the_complement_of_document_without_results(
        self, solving_framework: Framework
    ) -> None:
        document = _solved_network().model_dump(mode="json")

        kept = _attributes_in(document_without_results(document))
        dropped = {parameter["attribute"] for parameter in list_output_parameters(document)}

        assert kept | dropped == _attributes_in(document)
        assert not kept & dropped

    def test_an_unregistered_framework_answers_nothing(self) -> None:
        # No solving_framework fixture here, so the registry holds no framework at all.
        assert list_output_parameters(_solved_network().model_dump(mode="json")) == []

    def test_a_document_with_no_parameters_answers_nothing(
        self, solving_framework: Framework
    ) -> None:
        assert list_output_parameters({"framework_name": "solving_fw"}) == []

    def test_each_entry_is_the_document_s_own(self, solving_framework: Framework) -> None:
        document = _solved_network().model_dump(mode="json")

        found = list_output_parameters(document)

        assert any(parameter is entry for entry in document["parameters"] for parameter in found)


@pytest.mark.parametrize("value", ["hello", True])
def test_an_objective_that_is_not_a_number_or_a_sentinel_is_refused(value: Any) -> None:
    network = NetworkModel(name="n", framework_name="acme-fw", metadata={"objective": 1.0})

    with pytest.raises(ValidationError, match="objective' must be a number"):
        network.metadata = {"objective": value}

    assert network.metadata == {"objective": 1.0}


class _CostFamilyFramework(MockFramework):
    @property
    def component_types(self) -> tuple[ComponentType, ...]:
        cost = ParameterType(
            name="cost",
            framework_name=self.name,
            value_type=ValueType.FLOAT,
            display_name="cost",
            is_output_field=False,
            series_support=SeriesSupport.NONE,
        )
        family = PortFamily(
            name="cost", base="cost", input=True, pattern=r"^cost\[costs=[a-z]+\](?![\s\S])"
        )
        return (
            ComponentType(
                name="Tech",
                framework_name=self.name,
                url_token="techs",
                parameter_types=(cost,),
                port_families=(family,),
            ),
        )


def test_a_family_members_kind_is_checked_by_validate() -> None:
    from tz_ps_models.errors import InvalidNetworkValuesError

    Framework.register(_CostFamilyFramework("cost_fw"))
    network = NetworkModel(name="n", framework_name="cost_fw", timesteps=("a", "b"))
    component = ComponentModel(name="pv", component_type="Tech")
    # A restored network holds what it was saved with; set_parameter alone would refuse.
    component.set_parameter(
        Parameter(attribute="cost[costs=monetary]", values=(1.0, 2.0)), check_capability=False
    )
    network.add_or_replace(component)

    with pytest.raises(InvalidNetworkValuesError) as raised:
        network.validate_values()

    (problem,) = raised.value.problems
    assert problem.location == "Tech.pv.cost[costs=monetary]"
    assert "as a series, but this framework says it is a constant" in problem.message


class _RuleFramework(MockFramework):
    """Refuses a component named "a" as a whole, and requires a Generator's bus."""

    @property
    def component_types(self) -> tuple[ComponentType, ...]:
        bus = ParameterType(
            name="bus",
            framework_name=self.name,
            value_type=ValueType.STRING,
            display_name="bus",
            is_output_field=False,
            references=FieldReference(
                kind=ReferenceKind.COMPONENT,
                component_types=("Bus",),
                strength=ReferenceStrength.REQUIRED,
            ),
        )
        return (
            ComponentType(name="Bus", framework_name=self.name, url_token="buses"),
            ComponentType(
                name="Generator",
                framework_name=self.name,
                url_token="generators",
                parameter_types=(bus,),
            ),
        )

    def list_network_problems(self, model: NetworkModel) -> list[Inconsistency]:
        return [
            Inconsistency(component.component_type, component.name, "name", "is refused")
            for component in model.components
            if component.name == "a"
        ]


def test_framework_network_problems_join_the_reference_problems_in_one_error() -> None:
    from tz_ps_models.errors import InvalidNetworkValuesError

    Framework.register(_RuleFramework("rule_fw"))
    network = NetworkModel(name="n", framework_name="rule_fw")
    network.add_or_replace(_component("a", "Generator", bus="b"))
    network.add_or_replace(ComponentModel(name="z", component_type="Bus"))

    with pytest.raises(InvalidNetworkValuesError) as raised:
        network.validate_values()

    assert [problem.location for problem in raised.value.problems] == [
        "Generator.a.bus",
        "Generator.a.name",
    ]
