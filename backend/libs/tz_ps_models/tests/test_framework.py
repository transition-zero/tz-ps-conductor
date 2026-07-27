"""Tests for the Framework registry."""

from __future__ import annotations

from collections.abc import Callable
from typing import Any

import pytest
from tz_ps_models import ComponentModel, NetworkModel
from tz_ps_models.component import ComponentType
from tz_ps_models.framework import ComponentModelFramework, Framework


class MockFramework(Framework):
    def __init__(
        self,
        name: str,
        make_component_fn: Callable[[dict[str, Any]], ComponentModel] | None = None,
        component_types: tuple[ComponentType, ...] = (),
    ) -> None:
        self._name = name
        self._make_component_fn = make_component_fn
        self._component_types = component_types

    @property
    def name(self) -> str:
        return self._name

    @property
    def component_types(self) -> tuple[ComponentType, ...]:
        return self._component_types

    def make_component(self, data: dict[str, Any]) -> ComponentModel:
        if self._make_component_fn is not None:
            return self._make_component_fn(data)
        return ComponentModel(name=data["name"], component_type="test")

    def import_network(self, network: Any) -> NetworkModel:
        raise NotImplementedError("`import_network` not implemented")


@pytest.fixture(autouse=True)
def clear_registry(monkeypatch: pytest.MonkeyPatch) -> None:
    """Isolate each test from module-level registry state."""
    monkeypatch.setattr("tz_ps_models.framework._frameworks", {})


# ---------------------------------------------------------------------------
# Framework.normalise_name
# ---------------------------------------------------------------------------


def test_normalise_name_strips_and_lowercases() -> None:
    assert Framework.normalise_name("  PyPSA  ") == "pypsa"


def test_normalise_name_rejects_an_empty_name() -> None:
    with pytest.raises(ValueError, match="must not be empty"):
        Framework.normalise_name("")


def test_normalise_name_rejects_a_whitespace_only_name() -> None:
    with pytest.raises(ValueError, match="must not be empty"):
        Framework.normalise_name("   ")


def test_normalise_name_agrees_with_the_key_register_stores_under() -> None:
    Framework.register(MockFramework("  PyPSA  "))

    assert Framework.get(Framework.normalise_name("PYPSA")).name == "  PyPSA  "


# ---------------------------------------------------------------------------
# Framework.register
# ---------------------------------------------------------------------------


def test_register_returns_framework() -> None:
    fw = Framework.register(MockFramework("pypsa"))
    assert isinstance(fw, Framework)


def test_register_sets_name() -> None:
    fw = Framework.register(MockFramework("pypsa"))
    assert fw.name == "pypsa"


def test_register_existing_returns_same_instance() -> None:
    fw1 = Framework.register(MockFramework("pypsa"))
    fw2 = Framework.register(MockFramework("pypsa"))
    assert fw1 is fw2


def test_register_is_case_insensitive() -> None:
    fw1 = Framework.register(MockFramework("PyPSA"))
    fw2 = Framework.register(MockFramework("pypsa"))
    assert fw1 is fw2
    assert fw1.name == "PyPSA"


def test_register_empty_name_raises() -> None:
    with pytest.raises(ValueError, match="must not be empty"):
        Framework.register(MockFramework(""))


def test_register_whitespace_name_raises() -> None:
    with pytest.raises(ValueError, match="must not be empty"):
        Framework.register(MockFramework("   "))


def test_register_distinct_names_return_different_instances() -> None:
    fw1 = Framework.register(MockFramework("pypsa"))
    fw2 = Framework.register(MockFramework("pandapower"))
    assert fw1 is not fw2


# ---------------------------------------------------------------------------
# Framework.get
# ---------------------------------------------------------------------------


def test_get_returns_registered_framework() -> None:
    fw = Framework.register(MockFramework("pypsa"))
    assert Framework.get("pypsa") is fw


def test_get_is_case_insensitive() -> None:
    fw = Framework.register(MockFramework("PyPSA"))
    assert Framework.get("pypsa") is fw


def test_get_unregistered_raises() -> None:
    with pytest.raises(KeyError):
        Framework.get("missing")


def test_get_empty_name_raises() -> None:
    with pytest.raises(ValueError, match="must not be empty"):
        Framework.get("")


# ---------------------------------------------------------------------------
# Framework.is_registered
# ---------------------------------------------------------------------------


def test_is_registered_true_for_registered_framework() -> None:
    Framework.register(MockFramework("PyPSA"))
    assert Framework.is_registered("pypsa") is True


def test_is_registered_false_for_unregistered_framework() -> None:
    assert Framework.is_registered("missing") is False


def test_is_registered_empty_name_raises() -> None:
    with pytest.raises(ValueError, match="must not be empty"):
        Framework.is_registered("")


# ---------------------------------------------------------------------------
# Framework.make_component
# ---------------------------------------------------------------------------


def test_make_component_calls_factory() -> None:
    calls: list[dict[str, str]] = []

    def recording_factory(data: dict[str, str]) -> ComponentModel:
        calls.append(data)
        return ComponentModel(name=data["name"], component_type="test")

    fw = Framework.register(MockFramework("pypsa", make_component_fn=recording_factory))
    fw.make_component({"name": "bus_1"})

    assert calls == [{"name": "bus_1"}]


def test_make_component_returns_component_model() -> None:
    fw = Framework.register(MockFramework("pypsa"))
    result = fw.make_component({"name": "gen_1"})
    assert isinstance(result, ComponentModel)
    assert result.name == "gen_1"


# ---------------------------------------------------------------------------
# Framework.import_network (default implementation)
# ---------------------------------------------------------------------------


def test_import_network_default_raises_when_not_overridden() -> None:
    """A Framework subclass that doesn't override import_network falls back to
    the Protocol's own default body, which must raise. Calling it via the base
    class (rather than a subclass that omits the override) sidesteps mypy's
    "trivial body" rule, which otherwise treats a non-overriding subclass as
    uninstantiable even though Python permits it at runtime."""
    fw = MockFramework("pypsa")
    with pytest.raises(NotImplementedError, match="`import_network` method is not implemented"):
        Framework.import_network(fw, object())


# ---------------------------------------------------------------------------
# ComponentModelFramework (the get_framework_or_fallback fallback)
# ---------------------------------------------------------------------------


def test_component_model_framework_name() -> None:
    assert ComponentModelFramework().name == "ComponentModelFramework"


def test_component_model_framework_import_network_raises() -> None:
    with pytest.raises(NotImplementedError, match="not implemented for ComponentModelFramework"):
        ComponentModelFramework().import_network(object())


# ---------------------------------------------------------------------------
# Framework.parameters_by_type
# ---------------------------------------------------------------------------


def _component_type(name: str, framework_name: str) -> ComponentType:
    return ComponentType(name=name, framework_name=framework_name, list_name=f"{name}s")


def test_parameters_by_type_with_matching_component_type_returns_empty_list() -> None:
    fw = Framework.register(MockFramework("pypsa"))
    component_type = _component_type("Bus", "pypsa")
    assert fw.parameters_by_type(component_type) == []


def test_parameters_by_type_rejects_component_type_from_another_framework() -> None:
    fw = Framework.register(MockFramework("pypsa"))
    component_type = _component_type("Bus", "pandapower")
    with pytest.raises(ValueError, match="Invalid component type for pypsa framework"):
        fw.parameters_by_type(component_type)


def test_parameters_by_type_with_matching_string_resolves_component_type() -> None:
    bus = _component_type("Bus", "pypsa")
    fw = Framework.register(MockFramework("pypsa", component_types=(bus,)))
    assert fw.parameters_by_type_name("bus") == []


def test_parameters_by_type_string_lookup_is_case_insensitive() -> None:
    bus = _component_type("Bus", "pypsa")
    fw = Framework.register(MockFramework("pypsa", component_types=(bus,)))
    assert fw.parameters_by_type_name("  BUS  ") == []


def test_parameters_by_type_unknown_string_raises() -> None:
    fw = Framework.register(
        MockFramework("pypsa", component_types=(_component_type("Bus", "pypsa"),))
    )
    with pytest.raises(ValueError, match="Invalid component type missing for pypsa framework"):
        fw.parameters_by_type_name("missing")


# ---------------------------------------------------------------------------
# Framework.require_component_type / Framework.component_type_matches_framework
# / Framework.owns_component_type
# ---------------------------------------------------------------------------


def test_require_component_type_returns_matching_type() -> None:
    bus = _component_type("Bus", "pypsa")
    fw = MockFramework("pypsa", component_types=(bus,))
    assert fw.require_component_type("Bus") == bus


def test_require_component_type_raises_for_unknown() -> None:
    fw = MockFramework("pypsa", component_types=(_component_type("Bus", "pypsa"),))
    with pytest.raises(ValueError, match="Invalid component type missing for pypsa framework"):
        fw.require_component_type("missing")


def test_require_component_type_is_case_insensitive() -> None:
    bus = _component_type("Bus", "pypsa")
    fw = MockFramework("pypsa", component_types=(bus,))
    assert fw.require_component_type("  BUS  ") == bus


def test_component_type_matches_framework_matches() -> None:
    bus = _component_type("Bus", "pypsa")
    assert Framework.component_type_matches_framework(bus, "pypsa") is True


def test_component_type_matches_framework_mismatch() -> None:
    bus = _component_type("Bus", "pandapower")
    assert Framework.component_type_matches_framework(bus, "pypsa") is False


def test_component_type_matches_framework_name_is_tidied() -> None:
    bus = _component_type("Bus", "  PyPSA  ")
    assert Framework.component_type_matches_framework(bus, "pypsa") is True


def test_owns_component_type_instance_method_matches() -> None:
    bus = _component_type("Bus", "pypsa")
    fw = MockFramework("pypsa")
    assert fw.owns_component_type(bus) is True


def test_owns_component_type_instance_method_mismatch() -> None:
    bus = _component_type("Bus", "pandapower")
    fw = MockFramework("pypsa")
    assert fw.owns_component_type(bus) is False
