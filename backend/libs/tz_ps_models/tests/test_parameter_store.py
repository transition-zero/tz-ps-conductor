"""Tests for per-component parameters and series projection."""

from __future__ import annotations

from typing import Any, ClassVar

import pytest
from pydantic import ValidationError
from tz_ps_models import ComponentKey, ComponentModel, Framework, NetworkModel, SeriesRemovalMode
from tz_ps_models.component import ComponentType
from tz_ps_models.errors import ValueKindError
from tz_ps_models.parameter import (
    Parameter,
    ParameterType,
    SeriesSupport,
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
                        series_support=SeriesSupport.OPTIONAL,
                        is_output_field=False,
                    ),
                    # Declared static, so a constant on it is legal. Stated rather
                    # than left absent: the constant round-trip test needs an
                    # attribute this framework does not call a series.
                    ParameterType(
                        name="marginal_cost",
                        framework_name="regfw",
                        value_type=ValueType.FLOAT,
                        display_name="marginal_cost",
                        series_support=SeriesSupport.NONE,
                        is_output_field=False,
                    ),
                ),
            ),
        )

    def build_component(self, data: dict[str, Any]) -> ComponentModel:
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
    component = network.find_component(_solar_key())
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

    def test_parameter_is_identified_by_attribute_alone(self) -> None:
        assert _param().attribute == "p_max_pu"

    def test_parameter_carries_no_component_identity(self) -> None:
        # component_type / component_name are not fields on Parameter; identity
        # lives on the owning component.
        assert set(Parameter.model_fields) == {"attribute", "value_kind", "x_values", "values"}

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
        assert gen.find_parameter("p_max_pu") == parameter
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
        assert gen.find_parameter("p_max_pu") is None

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
        gen.remove_series("p_max_pu", mode=SeriesRemovalMode.CLEAR)
        assert gen.find_parameter("p_max_pu") is None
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
        assert gen.find_parameter("p_max_pu") is None
        assert getattr(gen, "p_max_pu", None) is None

    def test_setting_an_empty_series_via_set_parameter_clears(self) -> None:
        gen = _Gen(name="solar", component_type="Generator")
        gen.set_parameter(_param(values=(0.1, 0.2)))
        gen.set_parameter(_param(values=()))
        assert gen.find_parameter("p_max_pu") is None

    def test_a_series_field_is_excluded_from_metadata(self) -> None:
        gen = _Gen(name="solar", component_type="Generator", p_nom=100.0)  # type: ignore[call-arg]
        gen.set_parameter(_param(values=(0.1, 0.2)))
        assert "p_max_pu" not in gen.metadata
        assert gen.metadata["p_nom"] == 100.0

    def test_a_series_field_is_excluded_from_serialize_write_body(self) -> None:
        gen = _Gen(name="solar", component_type="Generator", p_nom=100.0)  # type: ignore[call-arg]
        gen.set_parameter(_param(values=(0.1, 0.2)))
        assert "p_max_pu" not in gen.serialize_write_body()


class TestEffectiveValue:
    def test_precedence_series_then_static_then_none(self) -> None:
        network = _network(p_max_pu=0.5)
        key = _solar_key()
        # no series yet -> the static scalar
        assert network.find_value(key, "p_max_pu") == 0.5
        # a series overrides the static scalar
        _solar(network).set_parameter(_param(values=(0.1, 0.2)))
        assert network.find_value(key, "p_max_pu") == (0.1, 0.2)
        # neither series nor static -> None (registry default is not materialised)
        assert network.find_value(key, "marginal_cost") is None

    def test_find_value_of_unknown_component_is_none(self) -> None:
        assert _network().find_value(ComponentKey("ghost", "Generator"), "p_max_pu") is None

    def test_non_numeric_attribute_returns_none(self) -> None:
        # the static fallback must not return a non-numeric attribute value.
        assert _network().find_value(_solar_key(), "component_type") is None

    def test_extended_float_sentinel_static_is_returned(self) -> None:
        network = _network(p_max_pu="Infinity")
        assert network.find_value(_solar_key(), "p_max_pu") == "Infinity"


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
        assert network.list_component_parameters(_solar_key())

    def test_changing_timesteps_while_parameters_exist_is_allowed(self) -> None:
        # The alignment guard is deferred to a later network-validation step, so
        # changing timesteps no longer raises even while series are attached.
        network = _network()
        _solar(network).set_parameter(_param(values=(0.1, 0.2)))
        network.timesteps = ("x", "y", "z")
        assert network.timesteps == ("x", "y", "z")
        assert network.list_component_parameters(_solar_key())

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
        assert network.list_component_parameters(_solar_key())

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
        assert network.list_component_parameters(_solar_key()) == []
        assert network.parameters == ()

    def test_set_components_dropping_a_series_holder_drops_its_series(self) -> None:
        network = _network()
        _solar(network).set_parameter(_param(values=(0.1, 0.2)))
        other = _Gen(name="wind", component_type="Generator")
        network.set_components([other])
        assert network.list_component_parameters(_solar_key()) == []
        assert network.parameters == ()

    def test_set_components_replacing_same_key_replaces_its_series(self) -> None:
        # Replacing a component through set_components (same key, different object)
        # replaces its series with the replacement's own; a bare replacement
        # clears the slot.
        network = _network()
        _solar(network).set_parameter(_param(values=(0.1, 0.2)))
        replacement = _Gen(name="solar", component_type="Generator")
        network.set_components([replacement])
        assert network.list_component_parameters(_solar_key()) == []
        assert network.find_value(_solar_key(), "p_max_pu") is None

    def test_set_components_replacement_brings_its_own_series(self) -> None:
        network = _network()
        _solar(network).set_parameter(_param(values=(0.1, 0.2)))
        replacement = _Gen(name="solar", component_type="Generator")
        replacement.set_parameter(_param(values=(0.9, 0.8)))
        network.set_components([replacement])
        assert network.find_value(_solar_key(), "p_max_pu") == (0.9, 0.8)

    def test_replacing_a_component_replaces_its_series(self) -> None:
        # A series rides on its component: a fresh replacement carrying no series
        # clears the slot; the displaced component's series go with it.
        network = _network()
        _solar(network).set_parameter(_param(values=(0.1, 0.2)))
        replacement = _Gen(name="solar", component_type="Generator")
        network.add_or_replace(replacement)
        assert replacement.parameters == ()
        assert network.list_component_parameters(_solar_key()) == []
        assert network.find_value(_solar_key(), "p_max_pu") is None

    def test_replacement_brings_its_own_series(self) -> None:
        network = _network()
        _solar(network).set_parameter(_param(values=(0.1, 0.2)))
        replacement = _Gen(name="solar", component_type="Generator")
        replacement.set_parameter(_param(values=(0.9, 0.8)))
        network.add_or_replace(replacement)
        assert network.find_value(_solar_key(), "p_max_pu") == (0.9, 0.8)

    def test_replacing_with_a_non_capable_component_is_allowed(self) -> None:
        # No capability revalidation on replace: the old series simply go.
        network = _network()
        _solar(network).set_parameter(_param(values=(0.1, 0.2)))

        class _PlainGen(ComponentModel):
            series_fields = frozenset()

        network.add_or_replace(_PlainGen(name="solar", component_type="Generator"))
        assert network.list_component_parameters(_solar_key()) == []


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

    def test_a_constant_keeps_its_kind_across_the_wire(self) -> None:
        """A series omits `value_kind` from the wire because SERIES is the default;
        a constant must not, or it loads back as a one-value series.

        The load itself would still succeed - nothing validates value counts on
        load - so the network would save, reload wrong, and fail its next save or
        solve. The assertions below pin the kind on both sides of the wire, which
        is what catches it; the timestep count only makes `validate_values` a
        second witness.
        """
        from tz_ps_models.parameter import ValueKind

        Framework.register(_RegisteredFramework())
        network = NetworkModel(name="n", framework_name="regfw", timesteps=("s0", "s1", "s2"))
        network.set_components([_Gen(name="solar", component_type="Generator")])
        _solar(network).set_parameter(
            Parameter(attribute="marginal_cost", value_kind=ValueKind.CONSTANT, values=(10.0,))
        )

        dumped = network.model_dump()
        assert dumped["parameters"][0]["value_kind"] == "constant"

        restored = NetworkModel.model_validate(dumped)
        reloaded = restored.list_component_parameters(_solar_key())[0]
        assert reloaded.value_kind is ValueKind.CONSTANT
        assert reloaded.values == (10.0,)
        restored.validate_values()

    def test_an_empty_series_clears_an_attribute_held_as_a_constant(self) -> None:
        # The other slot has to be released, not just the field cleared. Without
        # that, "clear this attribute" leaves the constant in place and reads back
        # as though nothing was asked.
        from tz_ps_models.parameter import ValueKind

        network = _registered_network()
        solar = _solar(network)
        solar.set_parameter(
            Parameter(attribute="p_max_pu", value_kind=ValueKind.CONSTANT, values=(7.0,))
        )
        assert solar.find_parameter("p_max_pu") is not None

        solar.set_parameter(Parameter(attribute="p_max_pu", values=()))

        assert solar.find_parameter("p_max_pu") is None

    def test_a_refused_parameter_names_the_component_that_held_it(self) -> None:
        """A stored network holds hundreds of parameters across dozens of components.

        Pydantic names only the offending key, and the component identity is
        stripped from the entry before `Parameter` ever sees it, so on its own the
        refusal cannot say which entry to edit.
        """
        network = _registered_network()
        _solar(network).set_parameter(_param(values=(0.1, 0.2)))
        dumped = network.model_dump()
        dumped["parameters"][0]["coordinates"] = {"region": "R1"}

        with pytest.raises((ValueError, ValidationError)) as refused:
            NetworkModel.model_validate(dumped)

        message = str(refused.value)
        assert "coordinates" in message
        assert "solar" in message, message
        assert "p_max_pu" in message, message

    def test_a_wire_entry_holding_no_values_is_refused(self) -> None:
        """Nothing this project writes can produce one.

        Clearing a slot removes the entry, and a constant holding no values cannot
        be constructed, so an empty list on the wire is a hand edit, a foreign
        writer, or corruption. Loading it drops the entry and reports nothing,
        which is the failure a retired key is refused to prevent.
        """
        network = _registered_network()
        _solar(network).set_parameter(_param(values=(0.1, 0.2)))
        dumped = network.model_dump()
        dumped["parameters"][0]["values"] = []

        with pytest.raises((ValueError, ValidationError), match="p_max_pu"):
            NetworkModel.model_validate(dumped)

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
        assert network.find_value(key, "p_max_pu") == (0.1, 0.2)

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
        assert restored.find_value(_solar_key(), "p_max_pu") == (0.1, 0.2)


def test_changing_an_attributes_value_kind_replaces_it_and_says_so() -> None:
    from tz_ps_models.parameter import ValueKind

    generator = _Gen(name="g1", component_type="generator")
    constant = Parameter(
        attribute="p_max_pu",
        value_kind=ValueKind.CONSTANT,
        values=(30.0,),
    )
    generator.set_parameter(constant)

    # Value kind is a property of the parameter, not part of its identity, so the
    # key is still the attribute alone and this is a plain overwrite.
    displaced = generator.set_parameter(Parameter(attribute="p_max_pu", values=(0.5, 0.5)))

    assert displaced == constant
    held = generator.find_parameter("p_max_pu")
    assert held is not None
    assert held.values == (0.5, 0.5)


def test_a_constant_replaces_a_series_on_the_same_attribute() -> None:
    from tz_ps_models.parameter import ValueKind

    generator = _Gen(name="g1", component_type="generator")
    generator.p_max_pu = (0.1, 0.2)
    displaced = generator.set_parameter(
        Parameter(attribute="p_max_pu", value_kind=ValueKind.CONSTANT, values=(30.0,))
    )

    # Same attribute: one slot, whichever store backs it.
    assert displaced is not None and displaced.values == (0.1, 0.2)
    assert len(generator.parameters) == 1
    held = generator.find_parameter("p_max_pu")
    assert held is not None
    assert held.value_kind is ValueKind.CONSTANT


def test_a_constant_can_be_removed_again() -> None:
    from tz_ps_models.parameter import ValueKind

    generator = _Gen(name="g1", component_type="generator")
    generator.set_parameter(
        Parameter(attribute="p_max_pu", value_kind=ValueKind.CONSTANT, values=(30.0,))
    )

    assert generator.remove_series("p_max_pu") is not None
    assert generator.find_parameter("p_max_pu") is None
    assert generator.has_parameters is False


def test_a_constant_does_not_need_the_attribute_to_be_series_capable() -> None:
    from tz_ps_models.parameter import ValueKind

    component = ComponentModel(name="c1", component_type="technology")
    # An operating life does not vary, so it is not a series and the
    # series-capability rule has nothing to say about it.
    component.set_parameter(
        Parameter(attribute="operating_life", value_kind=ValueKind.CONSTANT, values=(30.0,))
    )
    assert component.find_parameter("operating_life") is not None


def test_a_constants_value_in_force_is_a_scalar_not_a_one_long_series() -> None:
    from tz_ps_models.parameter import ValueKind

    component = ComponentModel(name="c1", component_type="technology")
    component.set_parameter(
        Parameter(attribute="operating_life", value_kind=ValueKind.CONSTANT, values=(30.0,))
    )

    # A constant is one value; reading it should give that value, not a tuple
    # holding it, or every caller has to know to unwrap.
    assert component.find_value("operating_life") == 30.0


def test_a_constant_gives_back_the_scalar_it_replaced() -> None:
    from tz_ps_models.parameter import ValueKind

    component = ComponentModel(name="c1", component_type="technology")
    component.operating_life = 5.0
    component.set_parameter(
        Parameter(attribute="operating_life", value_kind=ValueKind.CONSTANT, values=(30.0,))
    )

    # A constant shares the attribute's slot with any scalar there, exactly as a
    # series does, so removing it reverts to that scalar rather than losing it.
    component.remove_series("operating_life")
    assert component.find_value("operating_life") == 5.0


def test_removing_a_constant_can_clear_the_slot_instead() -> None:
    from tz_ps_models.component import SeriesRemovalMode
    from tz_ps_models.parameter import ValueKind

    component = ComponentModel(name="c1", component_type="technology")
    component.operating_life = 5.0
    component.set_parameter(
        Parameter(attribute="operating_life", value_kind=ValueKind.CONSTANT, values=(30.0,))
    )

    component.remove_series("operating_life", mode=SeriesRemovalMode.CLEAR)
    assert component.find_value("operating_life") is None


def test_assigning_a_series_over_a_constant_replaces_it() -> None:
    from tz_ps_models.parameter import ValueKind

    generator = _Gen(name="g1", component_type="generator")
    generator.set_parameter(
        Parameter(attribute="p_max_pu", value_kind=ValueKind.CONSTANT, values=(0.5,))
    )
    generator.p_max_pu = [1.0, 2.0, 3.0]

    # Direct assignment is a documented way to attach a series, so it has to
    # honour the same one-slot rule set_parameter does - otherwise the attribute
    # holds two parameters with the same identity and the network cannot reload.
    assert len(generator.parameters) == 1
    assert generator.find_value("p_max_pu") == (1.0, 2.0, 3.0)


def test_assigning_a_scalar_over_a_constant_replaces_it() -> None:
    from tz_ps_models.parameter import ValueKind

    component = ComponentModel(name="c1", component_type="technology")
    component.set_parameter(
        Parameter(attribute="operating_life", value_kind=ValueKind.CONSTANT, values=(30.0,))
    )
    component.operating_life = 40.0

    # A scalar is static metadata, not a parameter, so the constant is gone and
    # nothing replaces it in the parameter list - the field alone holds the value.
    assert component.find_value("operating_life") == 40.0
    assert component.parameters == ()


def test_a_rejected_assignment_leaves_the_stored_value_alone() -> None:
    from pydantic import ValidationError
    from tz_ps_models.parameter import ValueKind

    component = ComponentModel(name="c1", component_type="technology")
    component.set_parameter(
        Parameter(attribute="operating_life", value_kind=ValueKind.CONSTANT, values=(30.0,))
    )

    with pytest.raises(ValidationError):
        component.operating_life = {"not": "a value"}

    # The write never happened, so nothing it would have displaced may be gone.
    assert component.find_value("operating_life") == 30.0


def test_a_scalar_written_over_a_constant_becomes_what_removal_reverts_to() -> None:
    from tz_ps_models.parameter import ValueKind

    generator = _Gen(name="g1", component_type="generator")
    generator.p_max_pu = 0.5
    generator.set_parameter(
        Parameter(attribute="p_max_pu", value_kind=ValueKind.CONSTANT, values=(0.7,))
    )
    generator.p_max_pu = 0.9
    generator.p_max_pu = [1.0, 2.0]

    # 0.9 is what the field held when the series took the slot, so that is what
    # removing the series must bring back - not the 0.5 from two writes earlier.
    generator.remove_series("p_max_pu")
    assert generator.find_value("p_max_pu") == 0.9


def test_a_copied_component_does_not_share_its_parameters() -> None:
    # model_copy(update=...) is how this project updates a frozen model, so a
    # copy that writes through to the original is the shape most likely to bite.
    from tz_ps_models.parameter import ValueKind

    # A constant, so both land in the explicit store rather than the component
    # field - that store is what a shared reference would leak through.
    renamed = _Gen(name="g1", component_type="generator")
    renamed.set_parameter(
        Parameter(attribute="p_max_pu", value_kind=ValueKind.CONSTANT, values=(1.0,))
    )
    other = renamed.model_copy(update={"name": "g2"})

    # The copy inherits the original's parameters. Asserted before it writes its
    # own, because overwriting the same attribute gives identical results whether
    # the inherited store arrived or was empty.
    inherited = other.find_parameter("p_max_pu")
    assert inherited is not None and inherited.values == (1.0,)

    other.set_parameter(
        Parameter(attribute="p_max_pu", value_kind=ValueKind.CONSTANT, values=(3.0,))
    )

    original = renamed.find_parameter("p_max_pu")
    copied = other.find_parameter("p_max_pu")
    assert original is not None
    assert copied is not None
    assert original.values == (1.0,)
    assert copied.values == (3.0,)


def test_two_spellings_of_one_attribute_are_refused() -> None:
    from tz_ps_models.errors import AttributeCollisionError

    component = ComponentModel(name="c1", component_type="technology")
    component.set_parameter(
        Parameter(attribute="CapitalCost", values=(1.0, 2.0)), check_capability=False
    )

    # An attribute is a parameter's whole identity, so two spellings differing
    # only by case would each hold half the data.
    with pytest.raises(AttributeCollisionError, match="CapitalCost"):
        component.set_parameter(
            Parameter(attribute="capitalcost", values=(3.0, 4.0)), check_capability=False
        )


def test_the_scalar_behind_a_series_is_a_session_memory() -> None:
    from tz_ps_models.component import SeriesRemovalMode
    from tz_ps_models.network import NetworkModel

    network = _registered_network()
    solar = _solar(network)
    solar.p_max_pu = 0.5
    solar.set_parameter(_param(values=(0.1, 0.2)))

    reloaded = NetworkModel.model_validate(network.model_dump())
    restored = _solar(reloaded)

    # The scalar a series displaced is not on the wire - there is nowhere to put
    # it - so a reloaded network reverts to nothing rather than to 0.5.
    assert solar.remove_series("p_max_pu", mode=SeriesRemovalMode.REVERT_TO_STATIC) is not None
    assert solar.find_value("p_max_pu") == 0.5
    assert restored.remove_series("p_max_pu", mode=SeriesRemovalMode.REVERT_TO_STATIC) is not None
    assert restored.find_value("p_max_pu") is None


def test_a_second_spelling_is_refused_on_assignment_too() -> None:
    # set_parameter refuses it, so a network could only reach this state through
    # assignment - and it saves cleanly, then fails to load. One such component
    # makes every network in the project unlistable, because listing validates
    # each one to read its key.
    from tz_ps_models.component import ComponentModel
    from tz_ps_models.errors import AttributeCollisionError
    from tz_ps_models.parameter import Parameter, ValueKind

    component = ComponentModel(name="COAL", component_type="technology")
    component.set_parameter(
        Parameter(
            attribute="CapitalCost",
            value_kind=ValueKind.CONSTANT,
            values=(5.0,),
        ),
        check_capability=False,
    )

    with pytest.raises(AttributeCollisionError, match="CapitalCost"):
        component.capitalcost = 7.0


def test_two_spellings_given_at_construction_are_refused() -> None:
    # Pydantic wraps whatever a validator raises, so this path reports a
    # ValidationError where the other two report AttributeCollisionError. A
    # caller catching the typed error catches two of the three write paths.
    from pydantic import ValidationError
    from tz_ps_models.component import ComponentModel

    with pytest.raises(ValidationError, match="only by case"):
        data: dict[str, Any] = {
            "name": "COAL",
            "component_type": "technology",
            "CapitalCost": 5.0,
            "capitalcost": 7.0,
        }
        ComponentModel(**data)


def test_a_series_evicts_the_constant_sharing_its_slot() -> None:
    """The component field and the explicit entry are one slot.

    Without the eviction the attribute holds two parameters of identical
    identity: the network still saves, and fails to load.
    """
    from tz_ps_models.component import ComponentModel
    from tz_ps_models.network import NetworkModel
    from tz_ps_models.parameter import Parameter, ValueKind

    component = ComponentModel(name="COAL", component_type="technology")
    component.set_parameter(
        Parameter(attribute="capital_cost", value_kind=ValueKind.CONSTANT, values=(5.0,)),
        check_capability=False,
    )
    component.set_parameter(
        Parameter(attribute="capital_cost", values=(1.0, 2.0)), check_capability=False
    )

    held = component.parameters
    assert len(held) == 1
    assert held[0].value_kind is ValueKind.SERIES

    network = NetworkModel(name="n", framework_name="pypsa", timesteps=("a", "b"))
    network.add_or_replace(component)
    reloaded = NetworkModel.model_validate(network.model_dump())
    assert len(reloaded.parameters) == 1


def test_a_series_is_held_in_the_component_field() -> None:
    """The routing rule, asserted from outside.

    Route this to the explicit store instead and the wire is identical - the
    parameter still projects. What changes is that the attribute stops
    answering, which is how a caller would meet it.
    """
    from tz_ps_models.parameter import Parameter

    generator = _Gen(name="g1", component_type="Generator")
    generator.set_parameter(Parameter(attribute="p_max_pu", values=(0.1, 0.5, 0.9)))

    assert getattr(generator, "p_max_pu", None) == (0.1, 0.5, 0.9)
    assert generator.find_parameter("p_max_pu") is not None
    assert len(generator.parameters) == 1

    # Direct assignment is the other way in, and must land in the same place.
    generator.p_max_pu = (0.2, 0.4)
    assert getattr(generator, "p_max_pu", None) == (0.2, 0.4)
    assert len(generator.parameters) == 1


def test_a_second_spelling_is_refused_when_a_series_is_assigned() -> None:
    # The series branch of __setattr__ is a third way in, and the guard must come
    # before the series-capability check or the collision is reported as the
    # wrong fault.
    from tz_ps_models.errors import AttributeCollisionError
    from tz_ps_models.parameter import Parameter

    generator = _Gen(name="solar", component_type="Generator")
    generator.set_parameter(
        Parameter(attribute="P_max_pu", values=(1.0, 2.0)),
        check_capability=False,
    )

    with pytest.raises(AttributeCollisionError, match="P_max_pu"):
        generator.p_max_pu = [3.0, 4.0]


def test_model_copy_will_not_smuggle_past_the_write_guards() -> None:
    """``model_copy(update=...)`` is the fourth write path, and the one this
    project's conventions tell callers to use.

    Assignment refuses a series on a non-capable attribute and refuses a second
    spelling; the copy must refuse both too, or a component saves and then
    cannot be loaded.
    """
    from tz_ps_models.errors import AttributeCollisionError

    generator = _Gen(name="solar", component_type="Generator")

    with pytest.raises(ValueError, match="series-capable"):
        generator.model_copy(update={"not_capable": [1.0, 2.0]})

    fields: dict[str, Any] = {
        "name": "g",
        "component_type": "Generator",
        "CapitalCost": 1.0,
    }
    held = _Gen(**fields)
    with pytest.raises(AttributeCollisionError, match="CapitalCost"):
        held.model_copy(update={"capitalcost": 2.0})


def test_model_copy_evicts_what_it_replaces() -> None:
    # Checking the update is not enough: it must take the same route an
    # assignment does. A series copied over an explicit constant leaves both,
    # two parameters of one identity, and the network saves and cannot be loaded.
    from tz_ps_models.network import NetworkModel
    from tz_ps_models.parameter import Parameter, ValueKind

    generator = _Gen(name="solar", component_type="Generator")
    generator.set_parameter(
        Parameter(attribute="p_max_pu", value_kind=ValueKind.CONSTANT, values=(1.0,))
    )

    copied = generator.model_copy(update={"p_max_pu": [2.0, 3.0]})

    assert len(copied.parameters) == 1
    assert copied.parameters[0].value_kind is ValueKind.SERIES

    network = NetworkModel(name="n", framework_name="pypsa", timesteps=("a", "b"))
    network.add_or_replace(copied)
    assert len(NetworkModel.model_validate(network.model_dump()).parameters) == 1


class _Curved(ComponentModel):
    """A generator that takes a curve on the two attributes below, and a series
    on one of them, as a framework's generated model declares it."""

    series_fields = frozenset({"p_max_pu"})
    curve_fields = frozenset({"p_max_pu", "marginal_cost"})


class TestValidatingACurve:
    """A curve is indexed by breakpoint, so neither of the two checks
    ``validate_values`` makes for a series applies to it.

    Its own shape is settled on ``Parameter``, which needs no network to judge
    it. Whether the attribute takes a curve at all is settled here, because the
    restore and import paths do not go through ``set_parameter``'s own check.
    """

    def _with_curve(self, attribute: str, timesteps: tuple[str, ...] = ("s0", "s1")) -> None:
        Framework.register(_RegisteredFramework())
        network = NetworkModel(name="n", framework_name="regfw", timesteps=timesteps)
        generator = _Curved(name="solar", component_type="Generator")
        network.set_components([generator])
        network.find_component(_solar_key()).set_parameter(  # type: ignore[union-attr]
            Parameter(
                attribute=attribute,
                value_kind=ValueKind.CURVE,
                x_values=(0.0, 0.5, 1.0),
                values=(0.0, 30.0, 75.0),
            ),
            check_capability=False,
        )
        network.validate_values()

    def test_a_curve_on_a_series_capable_attribute_validates(self) -> None:
        self._with_curve("p_max_pu")

    def test_a_curve_on_an_attribute_declared_static_validates(self) -> None:
        # marginal_cost is declared SeriesSupport.NONE, which resolves to a
        # declared kind of CONSTANT. A curve is neither, and the declaration is
        # about time rather than about curves, so it must not contradict one.
        self._with_curve("marginal_cost")

    def test_a_curve_is_not_measured_against_the_timesteps(self) -> None:
        # Three breakpoints against five timesteps is not a length mismatch: a
        # curve has no time axis at all.
        self._with_curve("p_max_pu", timesteps=("s0", "s1", "s2", "s3", "s4"))


class _Scaled(ComponentModel):
    """A component whose p_max_pu curve is scaled by p_nom, as a framework's
    generated model declares it."""

    series_fields = frozenset({"p_max_pu"})
    curve_fields = frozenset({"p_max_pu"})
    curve_scaled_by = {"p_max_pu": "p_nom"}


class _Absolute(ComponentModel):
    """A component whose capital_cost curve runs along an absolute axis, so no
    capacity scales it - as a framework's generated model declares it."""

    curve_fields = frozenset({"capital_cost"})


class _SignConstrained(ComponentModel):
    """A component whose efficiency curve may not change sign, as a framework's
    generated model declares it."""

    curve_fields = frozenset({"efficiency"})
    # Annotated because the base does not declare it yet; pydantic would read a
    # plain assignment as a new model field.
    curve_one_sign: ClassVar[frozenset[str]] = frozenset({"efficiency"})


class TestACurveThatMayNotChangeSign:
    """A conversion curve turns an input into an output, so a curve crossing zero
    would have the component run backwards partway along its own range. The
    framework has no formulation for that and refuses to build the model."""

    def _network(self, values: tuple[float, ...]) -> NetworkModel:
        Framework.register(_RegisteredFramework())
        network = NetworkModel(name="n", framework_name="regfw", timesteps=("s0",))
        network.set_components([_SignConstrained(name="solar", component_type="Generator")])
        network.find_component(_solar_key()).set_parameter(  # type: ignore[union-attr]
            Parameter(
                attribute="efficiency",
                value_kind=ValueKind.CURVE,
                x_values=(0.0, 0.5, 1.0),
                values=values,
            ),
            check_capability=False,
        )
        return network

    def test_an_all_positive_curve_validates(self) -> None:
        self._network((0.0, 0.3, 0.6)).validate_values()

    def test_an_all_negative_curve_validates(self) -> None:
        self._network((0.0, -0.3, -0.6)).validate_values()

    def test_a_curve_that_crosses_zero_is_refused(self) -> None:
        with pytest.raises(ValueKindError, match="one sign"):
            self._network((-0.2, 0.0, 0.6)).validate_values()


class TestACurveOnAnAttributeThatTakesNone:
    """``set_parameter`` settles capability when a curve is written, but the
    restore and import paths pass ``check_capability=False`` and trust what was
    validated when the network was written. The network boundary is where a curve
    that arrived that way is caught."""

    def _network(self, component: ComponentModel) -> NetworkModel:
        Framework.register(_RegisteredFramework())
        network = NetworkModel(name="n", framework_name="regfw", timesteps=("s0",))
        network.set_components([component])
        network.find_component(_solar_key()).set_parameter(  # type: ignore[union-attr]
            Parameter(
                attribute="p_max_pu",
                value_kind=ValueKind.CURVE,
                x_values=(0.0, 1.0),
                values=(0.0, 0.9),
            ),
            check_capability=False,
        )
        return network

    def test_a_curve_on_an_attribute_the_type_does_not_declare_is_refused(self) -> None:
        # _Absolute declares capital_cost and nothing else.
        with pytest.raises(ValueKindError, match="not curve-capable"):
            self._network(_Absolute(name="solar", component_type="Generator")).validate_values()

    def test_a_known_type_that_declares_no_curve_refuses_one(self) -> None:
        # _Gen is a framework's own model and declares no curve. That is an
        # answer, not a silence: it knows it takes none.
        with pytest.raises(ValueKindError, match="not curve-capable"):
            self._network(_Gen(name="solar", component_type="Generator")).validate_values()

    def test_a_component_the_framework_does_not_describe_is_left_alone(self) -> None:
        # A network restored without its framework degrades to plain
        # ComponentModels, which cannot say what any attribute takes. Absence of
        # an answer is not a denial: a stored network must still load.
        self._network(ComponentModel(name="solar", component_type="Generator")).validate_values()


class TestACurveOnAnAbsoluteAxis:
    """A curve whose x axis is an absolute quantity is scaled by nothing, so
    none of the capacity rules apply to it. It must still start at 0: a curve
    starting higher hides a lower bound the component does not declare, and the
    framework refuses it when the network is rebuilt.
    """

    def _network(self, x_values: tuple[float, ...]) -> NetworkModel:
        Framework.register(_RegisteredFramework())
        network = NetworkModel(name="n", framework_name="regfw", timesteps=("s0",))
        network.set_components([_Absolute(name="solar", component_type="Generator")])
        network.find_component(_solar_key()).set_parameter(  # type: ignore[union-attr]
            Parameter(
                attribute="capital_cost",
                value_kind=ValueKind.CURVE,
                x_values=x_values,
                values=(0.0, 400_000.0),
            ),
            check_capability=False,
        )
        return network

    def test_a_curve_starting_at_zero_validates(self) -> None:
        self._network((0.0, 500.0)).validate_values()

    def test_a_curve_starting_above_zero_is_refused(self) -> None:
        with pytest.raises(ValueKindError, match="must start at 0"):
            self._network((100.0, 500.0)).validate_values()

    def test_it_is_not_measured_against_a_capacity(self) -> None:
        # 500 is a capacity in MW, not a fraction of one, so the rule that a
        # per-unit curve reaches 1 must not be applied here.
        self._network((0.0, 500.0)).validate_values()


class TestACurveOnAPerUnitAxis:
    """A curve whose x axis is per-unit is scaled by the component's nominal
    capacity when the solver builds its model, so that capacity must be a fixed,
    positive, finite number. Storing one that is not gives a network that saves
    and cannot be solved.
    """

    def _network(
        self, x_values: tuple[float, ...] = (0.0, 1.0), **generator: float | bool
    ) -> NetworkModel:
        Framework.register(_RegisteredFramework())
        network = NetworkModel(name="n", framework_name="regfw", timesteps=("s0",))
        component = _Scaled(name="solar", component_type="Generator", **generator)  # type: ignore[arg-type]
        network.set_components([component])
        network.find_component(_solar_key()).set_parameter(  # type: ignore[union-attr]
            Parameter(
                attribute="p_max_pu",
                value_kind=ValueKind.CURVE,
                x_values=x_values,
                values=tuple(float(index) for index in range(len(x_values))),
            ),
            check_capability=False,
        )
        return network

    def test_a_curve_that_stops_short_of_the_full_capacity_is_refused(self) -> None:
        # A per-unit axis runs from none of the capacity to all of it. A curve
        # ending at 0.5 silently caps the component at half its capacity, which
        # the framework refuses when the network is rebuilt.
        with pytest.raises(ValueKindError, match="must reach 1"):
            self._network(x_values=(0.0, 0.5), p_nom=100.0).validate_values()

    def test_a_curve_that_does_not_start_at_zero_is_refused(self) -> None:
        with pytest.raises(ValueKindError, match="must start at 0"):
            self._network(x_values=(0.5, 1.0), p_nom=100.0).validate_values()

    def test_a_curve_reaching_past_the_full_capacity_validates(self) -> None:
        # Only a curve stopping short is a hidden bound; one that runs past 1 is
        # not, and the framework accepts it.
        self._network(x_values=(0.0, 1.0, 1.5), p_nom=100.0).validate_values()

    def test_a_fixed_positive_capacity_validates(self) -> None:
        self._network(p_nom=100.0).validate_values()

    def test_a_capacity_held_as_an_explicit_constant_validates(self) -> None:
        # A constant lives in the explicit parameter slot with its field cleared,
        # so reading the field alone reports a capacity that is there as missing
        # and refuses a network the framework builds.
        network = self._network()
        component = network.find_component(_solar_key())
        assert component is not None
        component.set_parameter(
            Parameter(attribute="p_nom", value_kind=ValueKind.CONSTANT, values=(100.0,))
        )

        network.validate_values()

    def test_an_extendable_component_is_refused(self) -> None:
        with pytest.raises(ValueKindError, match="fixed"):
            self._network(p_nom=100.0, p_nom_extendable=True).validate_values()

    def test_an_extendable_flag_held_as_a_constant_is_refused(self) -> None:
        # The flag shares the explicit-parameter slot the same way a capacity
        # does, and a cleared field reads as not extendable.
        network = self._network(p_nom=100.0)
        component = network.find_component(_solar_key())
        assert component is not None
        component.set_parameter(
            Parameter(attribute="p_nom_extendable", value_kind=ValueKind.CONSTANT, values=(1.0,))
        )

        with pytest.raises(ValueKindError, match="fixed"):
            network.validate_values()

    def test_a_zero_capacity_is_refused(self) -> None:
        with pytest.raises(ValueKindError, match="p_nom"):
            self._network(p_nom=0.0).validate_values()

    def test_a_missing_capacity_is_refused(self) -> None:
        with pytest.raises(ValueKindError, match="p_nom"):
            self._network().validate_values()
