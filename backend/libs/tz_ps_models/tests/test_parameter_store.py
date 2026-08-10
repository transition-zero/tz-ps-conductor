"""Tests for per-component parameters and series projection."""

from __future__ import annotations

from typing import Any

import pytest
from pydantic import ValidationError
from tz_ps_models import ComponentKey, ComponentModel, Framework, NetworkModel, SeriesRemoval
from tz_ps_models.component import ComponentType
from tz_ps_models.parameter import (
    Parameter,
    ParameterType,
    ValueType,
)


@pytest.fixture(autouse=True)
def clear_framework_registry(monkeypatch: pytest.MonkeyPatch) -> None:
    """Isolate each test from module-level framework registry state."""
    monkeypatch.setattr("tz_ps_models.framework._frameworks", {})


class _Gen(ComponentModel):
    """A generator whose p_max_pu attribute is series-capable."""

    series_fields = frozenset({"p_max_pu"})


class _RegisteredFramework(Framework):
    """A framework whose ComponentType carries capability, so rebuilt (bare-factory)
    components still resolve series capability on a round-trip."""

    @property
    def name(self) -> str:
        return "regfw"

    @property
    def component_types(self) -> tuple[ComponentType, ...]:
        return (
            ComponentType(
                name="Generator",
                framework_name="regfw",
                list_name="generators",
                parameter_types=(
                    ParameterType(
                        name="p_max_pu",
                        framework_name="regfw",
                        value_type=ValueType.FLOAT,
                        display_name="p_max_pu",
                        supports_series=True,
                        is_output_field=False,
                    ),
                ),
            ),
        )

    def make_component(self, data: dict[str, Any]) -> ComponentModel:
        extra = {k: v for k, v in data.items() if k not in ("name", "component_type")}
        return _Gen(name=data["name"], component_type=data["component_type"], **extra)

    def import_network(self, network: Any) -> NetworkModel:
        raise NotImplementedError


def _registered_network() -> NetworkModel:
    Framework.register(_RegisteredFramework())
    network = NetworkModel(name="n", framework_name="regfw", timesteps=("s0", "s1"))
    network.set_components([_Gen(name="solar", component_type="Generator")])
    return network


def _network(timesteps: Any = ("s0", "s1"), p_max_pu: Any = None) -> NetworkModel:
    network = NetworkModel(name="n", framework_name="test", timesteps=timesteps)
    generator = _Gen(name="solar", component_type="Generator", p_max_pu=p_max_pu)  # type: ignore[call-arg]
    network.set_components([generator])
    return network


def _solar_key() -> ComponentKey:
    return ComponentKey(name="solar", component_type="Generator")


def _solar(network: NetworkModel) -> ComponentModel:
    """The solar component held by ``network`` (series are set on it, not the network)."""
    component = network.get(_solar_key())
    assert component is not None
    return component


def _param(values: Any = (0.1, 0.2), attribute: str = "p_max_pu") -> Parameter:
    return Parameter(attribute=attribute, values=values)


def test_public_parameter_types_are_exported_from_the_package_root() -> None:
    # consumers use the `from tz_ps_models import ...` surface, as for
    # ComponentType / NetworkModel.
    from tz_ps_models import (  # noqa: F401
        Parameter,
        ParameterType,
        ValueType,
    )


class TestParameter:
    def test_values_are_held_as_a_tuple(self) -> None:
        assert _param(values=[0.1, 0.2, 0.3]).values == (0.1, 0.2, 0.3)

    def test_parameter_carries_its_attribute(self) -> None:
        assert _param().attribute == "p_max_pu"

    def test_parameter_carries_no_component_identity(self) -> None:
        # component_type / component_name are not fields on Parameter; identity
        # lives on the owning component. Within that component a parameter is
        # identified by its attribute plus its coordinates.
        assert set(Parameter.model_fields) == {"attribute", "values", "coordinates", "value_kind"}

    def test_non_finite_values_use_the_extended_float_sentinels(self) -> None:
        assert _param(values=["NaN", "Infinity", -1.0]).values == ("NaN", "Infinity", -1.0)

    def test_raw_non_finite_floats_are_coerced_to_sentinels(self) -> None:
        # non-finite floats must become sentinel strings, not stay as NaN/inf
        # (which would break round-trip equality and emit invalid JSON).
        assert _param(values=[float("nan"), float("inf"), float("-inf"), 0.5]).values == (
            "NaN",
            "Infinity",
            "-Infinity",
            0.5,
        )

    def test_coercible_non_finite_strings_become_sentinels(self) -> None:
        assert _param(values=["nan", "inf", "-inf", 0.5]).values == (
            "NaN",
            "Infinity",
            "-Infinity",
            0.5,
        )

    def test_numpy_non_finite_scalars_become_sentinels(self) -> None:
        numpy = pytest.importorskip("numpy")
        values = [numpy.float32("nan"), numpy.float32("inf"), numpy.float32("-inf")]
        assert _param(values=values).values == ("NaN", "Infinity", "-Infinity")

    def test_non_finite_survives_a_json_round_trip(self) -> None:
        p = _param(values=["nan", float("inf"), 0.5])
        restored = Parameter.model_validate_json(p.model_dump_json())
        assert restored == p


class TestImmutability:
    def test_the_model_is_frozen(self) -> None:
        p = _param()
        with pytest.raises(ValidationError):
            p.values = (9.9,)

    def test_values_are_an_immutable_tuple(self) -> None:
        assert isinstance(_param(values=[0.1, 0.2]).values, tuple)


class TestSerialisation:
    def test_values_dump_as_a_list(self) -> None:
        dumped = _param(values=[0.1, 0.2]).model_dump()
        assert dumped["values"] == [0.1, 0.2]
        assert isinstance(dumped["values"], list)

    def test_round_trips_equal(self) -> None:
        p = _param(values=[0.1, 0.2])
        assert Parameter.model_validate(p.model_dump()) == p


class TestComponentParameters:
    """A component owns its parameters: a series lives in the attribute's field
    and is projected back as a Parameter."""

    def test_a_series_assigned_to_a_capable_field_is_stored_as_a_tuple(self) -> None:
        gen = _Gen(name="solar", component_type="Generator")
        gen.p_max_pu = [0.1, 0.5, 0.9]
        assert gen.p_max_pu == (0.1, 0.5, 0.9)  # type: ignore[attr-defined]

    def test_a_series_on_a_non_capable_attribute_is_rejected_on_assignment(self) -> None:
        gen = _Gen(name="solar", component_type="Generator")
        with pytest.raises(ValueError, match="series-capable"):
            gen.v_nom = [1.0, 1.0]

    def test_set_parameter_rejects_a_non_capable_attribute(self) -> None:
        gen = _Gen(name="solar", component_type="Generator")
        with pytest.raises(ValueError, match="series-capable"):
            gen.set_parameter(_param(attribute="v_nom"))

    def test_set_parameter_accepts_and_projects_a_series(self) -> None:
        gen = _Gen(name="solar", component_type="Generator")
        parameter = _param(values=(0.1, 0.2))
        assert gen.set_parameter(parameter) is None
        assert gen.get_parameter("p_max_pu") == parameter
        assert gen.parameters == (parameter,)

    def test_set_parameter_replacing_returns_the_displaced_one(self) -> None:
        gen = _Gen(name="solar", component_type="Generator")
        first = _param(values=(0.1, 0.2))
        second = _param(values=(0.3, 0.4))
        gen.set_parameter(first)
        assert gen.set_parameter(second) == first
        assert gen.parameters == (second,)

    def test_remove_series_returns_it(self) -> None:
        gen = _Gen(name="solar", component_type="Generator")
        parameter = _param(values=(0.1, 0.2))
        gen.set_parameter(parameter)
        assert gen.remove_series("p_max_pu") == parameter
        assert gen.get_parameter("p_max_pu") is None

    def test_remove_reverts_to_the_static_scalar_by_default(self) -> None:
        # A series overwrites the field's scalar; removing it reverts to that
        # scalar rather than leaving the field unset.
        gen = _Gen(name="solar", component_type="Generator", p_max_pu=0.9)  # type: ignore[call-arg]
        gen.set_parameter(_param(values=(0.1, 0.2)))
        gen.remove_series("p_max_pu")
        assert gen.p_max_pu == 0.9  # type: ignore[attr-defined]

    def test_remove_with_clear_drops_the_static_too(self) -> None:
        gen = _Gen(name="solar", component_type="Generator", p_max_pu=0.9)  # type: ignore[call-arg]
        gen.set_parameter(_param(values=(0.1, 0.2)))
        gen.remove_series("p_max_pu", mode=SeriesRemoval.CLEAR)
        assert gen.get_parameter("p_max_pu") is None
        assert getattr(gen, "p_max_pu", None) is None

    def test_remove_reverts_to_none_when_no_static_was_set(self) -> None:
        gen = _Gen(name="solar", component_type="Generator")
        gen.set_parameter(_param(values=(0.1, 0.2)))
        gen.remove_series("p_max_pu")
        assert getattr(gen, "p_max_pu", None) is None

    def test_direct_assignment_remembers_the_static_for_revert(self) -> None:
        # Revert-to-static works for direct assignment, not only set_parameter.
        gen = _Gen(name="solar", component_type="Generator", p_max_pu=0.9)  # type: ignore[call-arg]
        gen.p_max_pu = [0.1, 0.2]
        gen.remove_series("p_max_pu")
        assert gen.p_max_pu == 0.9  # type: ignore[attr-defined]

    def test_scalar_assigned_over_a_series_updates_the_remembered_static(self) -> None:
        # A scalar written directly over a live series is the field's new static
        # value, so if the series is later removed, we revert to the new value,
        # not the scalar the first series displaced.
        gen = _Gen(name="solar", component_type="Generator", p_max_pu=5.0)  # type: ignore[call-arg]
        gen.p_max_pu = [1.0, 2.0]  # series displaces the 5.0
        gen.p_max_pu = 10.0  # scalar over the series: 10.0 is the new static
        gen.set_parameter(_param(values=(4.0, 5.0)))
        gen.remove_series("p_max_pu")
        assert gen.p_max_pu == 10.0  # type: ignore[attr-defined]

    def test_assigning_an_empty_list_clears_the_series(self) -> None:
        # An empty list means "no series": clear the field, discarding the scalar.
        gen = _Gen(name="solar", component_type="Generator", p_max_pu=0.9)  # type: ignore[call-arg]
        gen.p_max_pu = [0.1, 0.2]
        gen.p_max_pu = []
        assert gen.get_parameter("p_max_pu") is None
        assert getattr(gen, "p_max_pu", None) is None

    def test_setting_an_empty_series_via_set_parameter_clears(self) -> None:
        gen = _Gen(name="solar", component_type="Generator")
        gen.set_parameter(_param(values=(0.1, 0.2)))
        gen.set_parameter(_param(values=()))
        assert gen.get_parameter("p_max_pu") is None

    def test_a_series_field_is_excluded_from_metadata(self) -> None:
        gen = _Gen(name="solar", component_type="Generator", p_nom=100.0)  # type: ignore[call-arg]
        gen.set_parameter(_param(values=(0.1, 0.2)))
        assert "p_max_pu" not in gen.metadata
        assert gen.metadata["p_nom"] == 100.0

    def test_a_series_field_is_excluded_from_to_wire(self) -> None:
        gen = _Gen(name="solar", component_type="Generator", p_nom=100.0)  # type: ignore[call-arg]
        gen.set_parameter(_param(values=(0.1, 0.2)))
        assert "p_max_pu" not in gen.to_wire()


class TestEffectiveValue:
    def test_precedence_series_then_static_then_none(self) -> None:
        network = _network(p_max_pu=0.5)
        key = _solar_key()
        # no series yet -> the static scalar
        assert network.effective_value(key, "p_max_pu") == 0.5
        # a series overrides the static scalar
        _solar(network).set_parameter(_param(values=(0.1, 0.2)))
        assert network.effective_value(key, "p_max_pu") == (0.1, 0.2)
        # neither series nor static -> None (registry default is not materialised)
        assert network.effective_value(key, "marginal_cost") is None

    def test_effective_value_of_unknown_component_is_none(self) -> None:
        assert _network().effective_value(ComponentKey("ghost", "Generator"), "p_max_pu") is None

    def test_non_numeric_attribute_returns_none(self) -> None:
        # the static fallback must not return a non-numeric attribute value.
        assert _network().effective_value(_solar_key(), "component_type") is None

    def test_extended_float_sentinel_static_is_returned(self) -> None:
        network = _network(p_max_pu="Infinity")
        assert network.effective_value(_solar_key(), "p_max_pu") == "Infinity"


class TestEquality:
    def test_equality_includes_attached_parameters(self) -> None:
        a = _network()
        b = _network()
        assert a == b
        _solar(a).set_parameter(_param(values=(0.1, 0.2)))
        assert a != b
        _solar(b).set_parameter(_param(values=(0.1, 0.2)))
        assert a == b


class TestTimestepLifecycle:
    def test_identical_timestep_reassignment_is_a_noop(self) -> None:
        network = _network()
        _solar(network).set_parameter(_param(values=(0.1, 0.2)))
        network.timesteps = ("s0", "s1")  # identical canonical tuple
        assert network.timesteps == ("s0", "s1")
        assert network.parameters_for(_solar_key())

    def test_changing_timesteps_while_parameters_exist_is_allowed(self) -> None:
        # The alignment guard is deferred to a later network-validation step, so
        # changing timesteps no longer raises even while series are attached.
        network = _network()
        _solar(network).set_parameter(_param(values=(0.1, 0.2)))
        network.timesteps = ("x", "y", "z")
        assert network.timesteps == ("x", "y", "z")
        assert network.parameters_for(_solar_key())

    def test_clearing_timesteps_while_parameters_exist_is_allowed(self) -> None:
        network = _network()
        _solar(network).set_parameter(_param(values=(0.1, 0.2)))
        network.timesteps = ()
        assert network.timesteps == ()

    def test_identical_timesteps_as_a_one_shot_generator_is_a_noop(self) -> None:
        # the guard must not consume a generator before pydantic validates it.
        network = _network()
        _solar(network).set_parameter(_param(values=(0.1, 0.2)))
        network.timesteps = (s for s in ["s0", "s1"])  # type: ignore[assignment]
        assert network.timesteps == ("s0", "s1")
        assert network.parameters_for(_solar_key())

    def test_model_copy_canonicalises_the_timesteps_update(self) -> None:
        network = NetworkModel(name="n", framework_name="test", timesteps=("s0", "s1"))
        copy = network.model_copy(update={"timesteps": ["a", "b", "c"]})
        assert copy.timesteps == ("a", "b", "c")
        assert isinstance(copy.timesteps, tuple)


class TestComponentLifecycle:
    def test_removing_a_component_takes_its_parameters_with_it(self) -> None:
        # Orphaning is structurally impossible: a removed component carries its
        # parameters out with it, so removal is no longer guarded.
        network = _network()
        _solar(network).set_parameter(_param(values=(0.1, 0.2)))
        removed = network.remove_if_present(_solar_key())
        assert removed is not None
        assert network.parameters_for(_solar_key()) == []
        assert network.parameters == ()

    def test_set_components_dropping_a_series_holder_drops_its_series(self) -> None:
        network = _network()
        _solar(network).set_parameter(_param(values=(0.1, 0.2)))
        other = _Gen(name="wind", component_type="Generator")
        network.set_components([other])
        assert network.parameters_for(_solar_key()) == []
        assert network.parameters == ()

    def test_set_components_replacing_same_key_replaces_its_series(self) -> None:
        # Replacing a component through set_components (same key, different object)
        # replaces its series with the replacement's own; a bare replacement
        # clears the slot.
        network = _network()
        _solar(network).set_parameter(_param(values=(0.1, 0.2)))
        replacement = _Gen(name="solar", component_type="Generator")
        network.set_components([replacement])
        assert network.parameters_for(_solar_key()) == []
        assert network.effective_value(_solar_key(), "p_max_pu") is None

    def test_set_components_replacement_brings_its_own_series(self) -> None:
        network = _network()
        _solar(network).set_parameter(_param(values=(0.1, 0.2)))
        replacement = _Gen(name="solar", component_type="Generator")
        replacement.set_parameter(_param(values=(0.9, 0.8)))
        network.set_components([replacement])
        assert network.effective_value(_solar_key(), "p_max_pu") == (0.9, 0.8)

    def test_replacing_a_component_replaces_its_series(self) -> None:
        # A series rides on its component: a fresh replacement carrying no series
        # clears the slot; the displaced component's series go with it.
        network = _network()
        _solar(network).set_parameter(_param(values=(0.1, 0.2)))
        replacement = _Gen(name="solar", component_type="Generator")
        network.add_or_replace(replacement)
        assert replacement.parameters == ()
        assert network.parameters_for(_solar_key()) == []
        assert network.effective_value(_solar_key(), "p_max_pu") is None

    def test_replacement_brings_its_own_series(self) -> None:
        network = _network()
        _solar(network).set_parameter(_param(values=(0.1, 0.2)))
        replacement = _Gen(name="solar", component_type="Generator")
        replacement.set_parameter(_param(values=(0.9, 0.8)))
        network.add_or_replace(replacement)
        assert network.effective_value(_solar_key(), "p_max_pu") == (0.9, 0.8)

    def test_replacing_with_a_non_capable_component_is_allowed(self) -> None:
        # No capability revalidation on replace: the old series simply go.
        network = _network()
        _solar(network).set_parameter(_param(values=(0.1, 0.2)))

        class _PlainGen(ComponentModel):
            series_fields = frozenset()

        network.add_or_replace(_PlainGen(name="solar", component_type="Generator"))
        assert network.parameters_for(_solar_key()) == []


class TestRoundTrip:
    def test_serialised_shapes_are_lists(self) -> None:
        network = _registered_network()
        _solar(network).set_parameter(_param(values=(0.1, 0.2)))
        dumped = network.model_dump()
        assert isinstance(dumped["parameters"], list)
        parameter = dumped["parameters"][0]
        assert isinstance(parameter["values"], list)

    def test_wire_parameters_carry_component_identity(self) -> None:
        # The wire format leads each parameter entry with the owning component's
        # identity even though Parameter no longer stores it.
        network = _registered_network()
        _solar(network).set_parameter(_param(values=(0.1, 0.2)))
        parameter = network.model_dump()["parameters"][0]
        assert list(parameter.keys()) == [
            "component_type",
            "component_name",
            "attribute",
            "values",
        ]
        assert parameter["component_type"] == "Generator"
        assert parameter["component_name"] == "solar"

    def test_series_are_not_emitted_in_the_component_body(self) -> None:
        # A series lives in the network-level parameters list, never on the
        # component payload, so the component body stays lean.
        network = _registered_network()
        _solar(network).set_parameter(_param(values=(0.1, 0.2)))
        component_body = network.model_dump()["components"][0]
        assert "p_max_pu" not in component_body

    def test_round_trips_equal_including_non_finite(self) -> None:
        network = _registered_network()
        _solar(network).set_parameter(_param(values=("NaN", "Infinity")))
        restored = NetworkModel.model_validate(network.model_dump())
        assert restored == network

    def test_duplicate_serialised_parameter_keys_are_rejected(self) -> None:
        network = _registered_network()
        _solar(network).set_parameter(_param(values=(0.1, 0.2)))
        dumped = network.model_dump()
        dumped["parameters"].append(dict(dumped["parameters"][0]))
        with pytest.raises((ValueError, ValidationError), match="duplicate"):
            NetworkModel.model_validate(dumped)

    def test_parameters_restore_without_a_registered_framework(self) -> None:
        # A stored payload must reload even when its framework carries no
        # capability metadata (unregistered, or no ComponentType): the data was
        # valid when written, so restore trusts it rather than re-resolving
        # capability against a framework that may not be present in this process.
        payload = {
            "name": "n",
            "framework_name": "unregistered",
            "timesteps": ["a", "b"],
            "components": [{"name": "solar", "component_type": "Generator", "p_nom": 100.0}],
            "parameters": [
                {
                    "component_type": "Generator",
                    "component_name": "solar",
                    "attribute": "p_max_pu",
                    "values": [0.1, 0.2],
                }
            ],
        }
        network = NetworkModel.model_validate(payload)  # must not raise
        key = ComponentKey("solar", "Generator")
        assert network.effective_value(key, "p_max_pu") == (0.1, 0.2)

    def test_restore_rejects_a_non_list_parameters_field(self) -> None:
        payload = {
            "name": "n",
            "framework_name": "unregistered",
            "timesteps": ["a"],
            "components": [],
            "parameters": 123,
        }
        with pytest.raises((ValueError, ValidationError), match="list or tuple"):
            NetworkModel.model_validate(payload)

    def test_restore_rejects_a_non_mapping_parameter_entry(self) -> None:
        payload = {
            "name": "n",
            "framework_name": "unregistered",
            "timesteps": ["a"],
            "components": [],
            "parameters": [123],
        }
        with pytest.raises((ValueError, ValidationError), match="must be a mapping"):
            NetworkModel.model_validate(payload)

    def test_restore_rejects_a_parameter_missing_its_component_identity(self) -> None:
        # A malformed entry must surface as a ValidationError, not a raw KeyError.
        payload = {
            "name": "n",
            "framework_name": "unregistered",
            "timesteps": ["a", "b"],
            "components": [{"name": "solar", "component_type": "Generator"}],
            "parameters": [{"attribute": "p_max_pu", "values": [0.1, 0.2]}],
        }
        with pytest.raises((ValueError, ValidationError), match="component_name"):
            NetworkModel.model_validate(payload)

    def test_restore_rejects_a_parameter_for_an_unknown_component(self) -> None:
        payload = {
            "name": "n",
            "framework_name": "unregistered",
            "timesteps": ["a", "b"],
            "components": [],
            "parameters": [
                {
                    "component_type": "Generator",
                    "component_name": "ghost",
                    "attribute": "p_max_pu",
                    "values": [0.1, 0.2],
                }
            ],
        }
        with pytest.raises((ValueError, ValidationError), match="no component"):
            NetworkModel.model_validate(payload)

    def test_series_survives_dump_reload_under_unregistered_framework(self) -> None:
        # The component class is not preserved by the generic factory, so
        # full-network equality is a separate, pre-existing matter; here we assert
        # the series round-trips.
        network = _network()  # framework "test" is not registered
        _solar(network).set_parameter(_param(values=(0.1, 0.2)))
        restored = NetworkModel.model_validate(network.model_dump())  # must not raise
        assert restored.parameters == network.parameters
        assert restored.effective_value(_solar_key(), "p_max_pu") == (0.1, 0.2)


# ---------------------------------------------------------------------------
# Coordinated parameters - many per attribute on one component
# ---------------------------------------------------------------------------


def test_two_coordinated_parameters_are_both_held() -> None:
    """Two parameters for one attribute both survive."""
    generator = _Gen(name="solar", component_type="Generator")
    day = Parameter(attribute="p_max_pu", values=(0.1, 0.2), coordinates=(("timeslice", "ID"),))
    night = Parameter(attribute="p_max_pu", values=(0.3, 0.4), coordinates=(("timeslice", "IN"),))

    assert generator.set_parameter(day) is None
    assert generator.set_parameter(night) is None

    held = [p for p in generator.parameters if p.attribute == "p_max_pu"]
    assert len(held) == 2
    assert {p.coordinates_key for p in held} == {day.coordinates_key, night.coordinates_key}


def test_uncoordinated_parameter_wire_body_unchanged() -> None:
    """A parameter with no coordinates serializes as it did before they existed."""
    network = _registered_network()
    _solar(network).set_parameter(_param(values=(0.1, 0.2)))

    body = network.model_dump()["parameters"][0]

    assert "coordinates" not in body
    assert list(body.keys()) == ["component_type", "component_name", "attribute", "values"]


def _coord(attribute: str = "p_max_pu", *, slice_: str, values: Any = (0.1, 0.2)) -> Parameter:
    return Parameter(attribute=attribute, values=values, coordinates=(("timeslice", slice_),))


def test_same_identity_replaces_and_returns_displaced() -> None:
    """Attaching a parameter whose identity is already present replaces it."""
    generator = _Gen(name="solar", component_type="Generator")
    generator.set_parameter(_coord(slice_="ID", values=(0.1, 0.2)))

    displaced = generator.set_parameter(_coord(slice_="ID", values=(0.3, 0.4)))

    assert displaced is not None
    assert displaced.values == (0.1, 0.2)
    held = [p for p in generator.parameters if p.attribute == "p_max_pu"]
    assert len(held) == 1
    assert held[0].values == (0.3, 0.4)


def test_removing_one_coordinated_parameter_leaves_siblings() -> None:
    """Removing one parameter leaves its siblings attached."""
    generator = _Gen(name="solar", component_type="Generator")
    generator.set_parameter(_coord(slice_="ID"))
    generator.set_parameter(_coord(slice_="IN", values=(0.3, 0.4)))

    removed = generator.remove_series("p_max_pu", coordinates=(("timeslice", "ID"),))

    assert removed is not None
    assert removed.coordinates == (("timeslice", "ID"),)
    held = [p for p in generator.parameters if p.attribute == "p_max_pu"]
    assert len(held) == 1
    assert held[0].coordinates == (("timeslice", "IN"),)


def test_coordinated_and_uncoordinated_coexist() -> None:
    """A coordinated and an uncoordinated parameter for one attribute coexist."""
    generator = _Gen(name="solar", component_type="Generator")
    generator.set_parameter(Parameter(attribute="p_max_pu", values=(0.1, 0.2)))

    assert generator.set_parameter(_coord(slice_="ID", values=(0.7, 0.8))) is None

    held = [p for p in generator.parameters if p.attribute == "p_max_pu"]
    assert len(held) == 2
    plain = [p for p in held if not p.coordinates]
    assert len(plain) == 1
    assert plain[0].values == (0.1, 0.2)


def test_coordinated_parameter_is_not_metadata() -> None:
    """A coordinated parameter is not component metadata, in memory or on the wire."""
    generator = _Gen(name="solar", component_type="Generator", capital_cost=100.0)  # type: ignore[call-arg]
    generator.set_parameter(_coord(slice_="ID"))

    assert "capital_cost" in generator.metadata
    assert "p_max_pu" not in generator.metadata
    assert "capital_cost" in generator.wire_body()
    assert "p_max_pu" not in generator.wire_body()


def test_effective_value_ignores_coordinated_parameters() -> None:
    """The value in force is the plain one; coordinated parameters do not shadow it."""
    with_scalar = _Gen(name="solar", component_type="Generator", p_max_pu=0.5)  # type: ignore[call-arg]
    with_scalar.set_parameter(_coord(slice_="ID"))
    assert with_scalar.effective_value("p_max_pu") == 0.5

    without = _Gen(name="wind", component_type="Generator")
    without.set_parameter(_coord(slice_="ID"))
    assert without.effective_value("p_max_pu") is None


def test_coordinated_parameter_still_checks_capability() -> None:
    """A coordinated parameter on a non-series-capable attribute is rejected."""
    generator = _Gen(name="solar", component_type="Generator")
    incapable = Parameter(
        attribute="capacityfactor", values=(0.1,), coordinates=(("timeslice", "ID"),)
    )

    with pytest.raises(ValueError, match="capacityfactor"):
        generator.set_parameter(incapable)

    assert [p for p in generator.parameters if p.attribute == "capacityfactor"] == []


def test_parameters_for_returns_every_coordinated_parameter() -> None:
    """The network view returns every parameter a component holds, stably."""
    network = _registered_network()
    for slice_ in ("ID", "IN", "SD"):
        _solar(network).set_parameter(_coord(slice_=slice_))

    first = network.parameters_for(_solar_key())
    second = network.parameters_for(_solar_key())

    assert len(first) == 3
    assert [p.coordinates_key for p in first] == [p.coordinates_key for p in second]


def test_coordinated_parameters_round_trip() -> None:
    """A network with coordinated parameters survives a dump and restore."""
    network = _registered_network()
    _solar(network).set_parameter(_coord(slice_="ID", values=(0.1, 0.2)))
    _solar(network).set_parameter(_coord(slice_="IN", values=(0.3, 0.4)))

    restored = NetworkModel.model_validate(network.model_dump())

    held = restored.parameters_for(_solar_key())
    assert len(held) == 2
    assert {(p.coordinates, p.values) for p in held} == {
        ((("timeslice", "ID"),), (0.1, 0.2)),
        ((("timeslice", "IN"),), (0.3, 0.4)),
    }


def test_payload_without_coordinates_still_restores() -> None:
    """A stored network written before coordinates existed still restores."""
    network = _registered_network()
    _solar(network).set_parameter(_param(values=(0.1, 0.2)))
    payload = network.model_dump()
    assert "coordinates" not in payload["parameters"][0]

    restored = NetworkModel.model_validate(payload)

    held = restored.parameters_for(_solar_key())
    assert len(held) == 1
    assert held[0].coordinates == ()
    assert restored == NetworkModel.model_validate(network.model_dump())


def test_duplicate_coordinated_parameter_is_rejected() -> None:
    """Two entries with the same identity in one payload are rejected."""
    network = _registered_network()
    _solar(network).set_parameter(_coord(slice_="ID"))
    payload = network.model_dump()
    payload["parameters"].append(dict(payload["parameters"][0]))

    with pytest.raises(ValidationError, match="duplicate parameter"):
        NetworkModel.model_validate(payload)


def test_payload_without_kind_still_restores() -> None:
    """A network stored before kinds existed restores with every parameter a series."""
    network = _registered_network()
    _solar(network).set_parameter(_param(values=(0.1, 0.2)))
    payload = network.model_dump()
    assert "value_kind" not in payload["parameters"][0]

    restored = NetworkModel.model_validate(payload)

    held = restored.parameters_for(_solar_key())
    assert [p.value_kind for p in held] == ["series"]
