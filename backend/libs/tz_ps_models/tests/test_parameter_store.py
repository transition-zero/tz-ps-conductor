"""Tests for the in-memory Parameter store, selectors identity, and Network series API."""

from __future__ import annotations

from typing import Any

import pytest
from pydantic import ValidationError
from tz_ps_models import ComponentKey, ComponentModel, Framework, NetworkModel
from tz_ps_models.component import ComponentType
from tz_ps_models.parameter import (
    Parameter,
    ParameterKey,
    ParameterType,
    ValueKind,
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


def _param(
    values: Any = (0.1, 0.2),
    selectors: Any = (),
    attribute: str = "p_max_pu",
    component_name: str = "solar",
    component_type: str = "Generator",
) -> Parameter:
    return Parameter(
        component_type=component_type,
        component_name=component_name,
        attribute=attribute,
        value_kind=ValueKind.TIME_SERIES,
        values=values,
        selectors=selectors,
    )


def test_public_parameter_types_are_exported_from_the_package_root() -> None:
    # consumers use the `from tz_ps_models import ...` surface, as for
    # ComponentType / NetworkModel.
    from tz_ps_models import (  # noqa: F401
        Parameter,
        ParameterKey,
        ParameterType,
        ValueKind,
        ValueType,
    )


class TestParameter:
    def test_values_are_held_as_a_tuple(self) -> None:
        assert _param(values=[0.1, 0.2, 0.3]).values == (0.1, 0.2, 0.3)

    def test_parameter_key_orders_name_first(self) -> None:
        assert _param().parameter_key == ParameterKey("solar", "Generator", "p_max_pu", "")

    def test_no_selectors_key_is_empty(self) -> None:
        assert _param().selectors_key == ""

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


class TestSelectors:
    def test_identity_is_order_independent(self) -> None:
        a = _param(selectors={"fuel": "gas", "mode": "1"})
        b = _param(selectors={"mode": "1", "fuel": "gas"})
        assert a.selectors_key == b.selectors_key
        assert a.parameter_key == b.parameter_key

    def test_keys_are_lowercased_and_sorted(self) -> None:
        assert _param(selectors={"Mode": "1", "Fuel": "gas"}).selectors == (
            ("fuel", "gas"),
            ("mode", "1"),
        )

    def test_case_collision_is_rejected(self) -> None:
        with pytest.raises(ValidationError, match="collides"):
            _param(selectors={"FUEL": "gas", "fuel": "electricity"})

    def test_a_string_is_rejected_with_a_clear_message(self) -> None:
        # a bare string is not a mapping or sequence of pairs; without an explicit
        # guard it fails with a cryptic "not enough values to unpack" from a
        # deserialised payload, so reject it plainly instead.
        with pytest.raises(ValidationError, match="not a string"):
            _param(selectors="fuel")


class TestImmutability:
    def test_the_model_is_frozen(self) -> None:
        p = _param()
        with pytest.raises(ValidationError):
            p.values = (9.9,)

    def test_values_are_an_immutable_tuple(self) -> None:
        assert isinstance(_param(values=[0.1, 0.2]).values, tuple)

    def test_selectors_cannot_be_reassigned(self) -> None:
        p = _param(selectors={"fuel": "gas"})
        with pytest.raises(ValidationError):
            p.selectors = (("fuel", "coal"),)


class TestSerialisation:
    def test_values_dump_as_a_list_and_selectors_as_a_dict(self) -> None:
        dumped = _param(values=[0.1, 0.2], selectors={"fuel": "gas"}).model_dump()
        assert dumped["values"] == [0.1, 0.2]
        assert isinstance(dumped["values"], list)
        assert dumped["selectors"] == {"fuel": "gas"}
        assert dumped["value_kind"] == "time_series"

    def test_round_trips_equal(self) -> None:
        p = _param(values=[0.1, 0.2], selectors={"fuel": "gas"})
        assert Parameter.model_validate(p.model_dump()) == p


class TestSetParameter:
    def test_valid_timeseries_accepted(self) -> None:
        network = _network()
        parameter = _param(values=(0.1, 0.2))
        assert network.set_parameter(parameter) is None
        assert network.get_parameter(parameter.parameter_key) == parameter
        assert parameter in network.parameters_for(_solar_key())

    def test_non_capable_field_rejected(self) -> None:
        # the component and a timestep exist, so this can only fail on capability.
        network = _network()
        with pytest.raises(ValueError, match="series-capable"):
            network.set_parameter(_param(attribute="v_nom"))

    def test_unknown_component_rejected(self) -> None:
        network = _network()
        with pytest.raises(ValueError, match="no component"):
            network.set_parameter(_param(component_name="ghost"))

    def test_wrong_length_rejected(self) -> None:
        network = _network(timesteps=("s0", "s1"))
        with pytest.raises(ValueError, match="timestep"):
            network.set_parameter(_param(values=(0.1, 0.2, 0.3)))

    def test_no_timesteps_rejected(self) -> None:
        network = _network(timesteps=())
        with pytest.raises(ValueError, match="timestep"):
            network.set_parameter(_param(values=()))

    def test_replace_returns_the_displaced_parameter(self) -> None:
        network = _network()
        first = _param(values=(0.1, 0.2))
        second = _param(values=(0.3, 0.4))
        network.set_parameter(first)
        assert network.set_parameter(second) == first
        assert network.parameters_for(_solar_key()) == [second]

    def test_remove_parameter_returns_it(self) -> None:
        network = _network()
        parameter = _param(values=(0.1, 0.2))
        network.set_parameter(parameter)
        assert network.remove_parameter(parameter.parameter_key) == parameter
        assert network.get_parameter(parameter.parameter_key) is None


class TestEffectiveValue:
    def test_precedence_series_then_static_then_none(self) -> None:
        network = _network(p_max_pu=0.5)
        key = _solar_key()
        # no series yet -> the static scalar
        assert network.effective_value(key, "p_max_pu") == 0.5
        # a series overrides the static scalar
        network.set_parameter(_param(values=(0.1, 0.2)))
        assert network.effective_value(key, "p_max_pu") == (0.1, 0.2)
        # neither series nor static -> None (registry default is not materialised)
        assert network.effective_value(key, "marginal_cost") is None

    def test_selectors_none_selects_the_parameter_with_no_selectors(self) -> None:
        network = _network()
        network.set_parameter(_param(values=(0.1, 0.2)))
        assert network.effective_value(_solar_key(), "p_max_pu", selectors=None) == (0.1, 0.2)

    def test_effective_value_of_unknown_component_is_none(self) -> None:
        assert _network().effective_value(ComponentKey("ghost", "Generator"), "p_max_pu") is None

    def test_non_numeric_attribute_returns_none(self) -> None:
        # the static fallback must not return a non-numeric attribute value.
        assert _network().effective_value(_solar_key(), "component_type") is None

    def test_extended_float_sentinel_static_is_returned(self) -> None:
        network = _network(p_max_pu="Infinity")
        assert network.effective_value(_solar_key(), "p_max_pu") == "Infinity"

    def test_a_selectored_miss_does_not_fall_back_to_the_no_selectors_static(self) -> None:
        network = _network(p_max_pu=0.5)
        result = network.effective_value(_solar_key(), "p_max_pu", selectors={"fuel": "gas"})
        assert result is None


class TestEquality:
    def test_equality_includes_attached_parameters(self) -> None:
        a = _network()
        b = _network()
        assert a == b
        a.set_parameter(_param(values=(0.1, 0.2)))
        assert a != b
        b.set_parameter(_param(values=(0.1, 0.2)))
        assert a == b


class TestTimestepLifecycle:
    def test_identical_timestep_reassignment_is_a_noop(self) -> None:
        network = _network()
        network.set_parameter(_param(values=(0.1, 0.2)))
        network.timesteps = ("s0", "s1")  # identical canonical tuple
        assert network.timesteps == ("s0", "s1")
        assert network.parameters_for(_solar_key())

    def test_changing_labels_while_parameters_exist_is_rejected(self) -> None:
        network = _network()
        network.set_parameter(_param(values=(0.1, 0.2)))
        with pytest.raises(ValueError, match="timesteps"):
            network.timesteps = ("x", "y")

    def test_clearing_timesteps_while_parameters_exist_is_rejected(self) -> None:
        network = _network()
        network.set_parameter(_param(values=(0.1, 0.2)))
        with pytest.raises(ValueError, match="timesteps"):
            network.timesteps = ()

    def test_model_copy_cannot_bypass_the_timestep_guard(self) -> None:
        network = _network()
        network.set_parameter(_param(values=(0.1, 0.2)))
        with pytest.raises(ValueError, match="timesteps"):
            network.model_copy(update={"timesteps": ()})

    def test_identical_timesteps_as_a_one_shot_generator_is_a_noop(self) -> None:
        # the guard must not consume a generator before pydantic validates it.
        network = _network()
        network.set_parameter(_param(values=(0.1, 0.2)))
        network.timesteps = (s for s in ["s0", "s1"])  # type: ignore[assignment]
        assert network.timesteps == ("s0", "s1")
        assert network.parameters_for(_solar_key())

    def test_model_copy_canonicalises_the_timesteps_update(self) -> None:
        network = NetworkModel(name="n", framework_name="test", timesteps=("s0", "s1"))
        copy = network.model_copy(update={"timesteps": ["a", "b", "c"]})
        assert copy.timesteps == ("a", "b", "c")
        assert isinstance(copy.timesteps, tuple)


class TestComponentLifecycle:
    def test_removing_a_component_with_series_is_rejected(self) -> None:
        network = _network()
        network.set_parameter(_param(values=(0.1, 0.2)))
        with pytest.raises(ValueError, match="attached parameters"):
            network.remove_if_present(_solar_key())

    def test_set_components_dropping_a_series_holder_is_rejected(self) -> None:
        network = _network()
        network.set_parameter(_param(values=(0.1, 0.2)))
        other = _Gen(name="wind", component_type="Generator")
        with pytest.raises(ValueError, match="attached parameters"):
            network.set_components([other])

    def test_replacing_a_component_revalidates_its_parameters(self) -> None:
        network = _network()
        network.set_parameter(_param(values=(0.1, 0.2)))

        class _PlainGen(ComponentModel):
            series_fields = frozenset()  # replacement no longer supports p_max_pu

        with pytest.raises(ValueError, match="series-capable"):
            network.add_or_replace(_PlainGen(name="solar", component_type="Generator"))


class TestRoundTrip:
    def test_serialised_shapes_are_lists_and_dicts(self) -> None:
        network = _registered_network()
        network.set_parameter(_param(values=(0.1, 0.2), selectors={"fuel": "gas"}))
        dumped = network.model_dump()
        assert isinstance(dumped["parameters"], list)
        parameter = dumped["parameters"][0]
        assert isinstance(parameter["values"], list)
        assert parameter["selectors"] == {"fuel": "gas"}

    def test_round_trips_equal_including_non_finite(self) -> None:
        network = _registered_network()
        network.set_parameter(_param(values=("NaN", "Infinity")))
        restored = NetworkModel.model_validate(network.model_dump())
        assert restored == network

    def test_duplicate_serialised_parameter_keys_are_rejected(self) -> None:
        network = _registered_network()
        network.set_parameter(_param(values=(0.1, 0.2)))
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
                    "value_kind": "time_series",
                    "values": [0.1, 0.2],
                }
            ],
        }
        network = NetworkModel.model_validate(payload)  # must not raise
        key = ComponentKey("solar", "Generator")
        assert network.effective_value(key, "p_max_pu") == (0.1, 0.2)

    def test_series_survives_dump_reload_under_unregistered_framework(self) -> None:
        # Length and component existence are still enforced on restore (data
        # consistency), only the capability check is skipped. The component class
        # is not preserved by the generic factory, so full-network equality is a
        # separate, pre-existing matter; here we assert the series round-trips.
        network = _network()  # framework "test" is not registered
        network.set_parameter(_param(values=(0.1, 0.2)))
        restored = NetworkModel.model_validate(network.model_dump())  # must not raise
        assert restored.parameters == network.parameters
        assert restored.effective_value(_solar_key(), "p_max_pu") == (0.1, 0.2)
