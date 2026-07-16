"""Tests for the Framework registry."""

from __future__ import annotations

from typing import Any

import pytest
from pydantic import ValidationError
from tz_ps_dw_models import ComponentModel, NetworkModel
from tz_ps_dw_models.framework import Framework, _tidy_framework_name


def _factory(data: dict[str, str]) -> ComponentModel:
    return ComponentModel(name=data["name"], component_type="test")


def _import_network(network: Any) -> NetworkModel:
    raise NotImplementedError


@pytest.fixture(autouse=True)
def clear_registry(monkeypatch: pytest.MonkeyPatch) -> None:
    """Isolate each test from module-level registry state."""
    monkeypatch.setattr("tz_ps_dw_models.framework._frameworks", {})


# ---------------------------------------------------------------------------
# _tidy_framework_name
# ---------------------------------------------------------------------------


def test_tidy_strips_and_lowercases() -> None:
    assert _tidy_framework_name("  PyPSA  ") == "pypsa"


def test_tidy_empty_raises() -> None:
    with pytest.raises(ValueError, match="must not be empty"):
        _tidy_framework_name("")


def test_tidy_whitespace_only_raises() -> None:
    with pytest.raises(ValueError, match="must not be empty"):
        _tidy_framework_name("   ")


# ---------------------------------------------------------------------------
# Framework.normalise_name
# ---------------------------------------------------------------------------


def test_normalise_name_is_the_public_face_of_the_same_rule() -> None:
    assert Framework.normalise_name("  PyPSA  ") == _tidy_framework_name("  PyPSA  ") == "pypsa"


def test_normalise_name_rejects_an_empty_name() -> None:
    with pytest.raises(ValueError, match="must not be empty"):
        Framework.normalise_name("   ")


def test_normalise_name_agrees_with_the_key_register_stores_under() -> None:
    Framework.register("  PyPSA  ", _factory, _import_network)

    assert Framework.get(Framework.normalise_name("PYPSA")).name == "pypsa"


# ---------------------------------------------------------------------------
# Framework.register
# ---------------------------------------------------------------------------


def test_register_returns_framework() -> None:
    fw = Framework.register("pypsa", _factory, _import_network)
    assert isinstance(fw, Framework)


def test_register_sets_name() -> None:
    fw = Framework.register("pypsa", _factory, _import_network)
    assert fw.name == "pypsa"


def test_register_existing_returns_same_instance() -> None:
    fw1 = Framework.register("pypsa", _factory, _import_network)
    fw2 = Framework.register("pypsa", _factory, _import_network)
    assert fw1 is fw2


def test_register_is_case_insensitive() -> None:
    fw1 = Framework.register("PyPSA", _factory, _import_network)
    fw2 = Framework.register("pypsa", _factory, _import_network)
    assert fw1 is fw2


def test_register_empty_name_raises() -> None:
    with pytest.raises(ValueError, match="must not be empty"):
        Framework.register("", _factory, _import_network)


def test_register_whitespace_name_raises() -> None:
    with pytest.raises(ValueError, match="must not be empty"):
        Framework.register("   ", _factory, _import_network)


def test_register_distinct_names_return_different_instances() -> None:
    fw1 = Framework.register("pypsa", _factory, _import_network)
    fw2 = Framework.register("pandapower", _factory, _import_network)
    assert fw1 is not fw2


def test_framework_rejects_extra_fields() -> None:
    """Framework inherits NamedModel, whose ``extra="forbid"`` should reject
    unknown fields so a typo fails loudly rather than being silently dropped."""
    with pytest.raises(ValidationError, match="Extra inputs are not permitted"):
        Framework(name="pypsa", unknown_field="oops")  # type: ignore[call-arg]


# ---------------------------------------------------------------------------
# Framework.get
# ---------------------------------------------------------------------------


def test_get_returns_registered_framework() -> None:
    fw = Framework.register("pypsa", _factory, _import_network)
    assert Framework.get("pypsa") is fw


def test_get_is_case_insensitive() -> None:
    fw = Framework.register("PyPSA", _factory, _import_network)
    assert Framework.get("pypsa") is fw


def test_get_unregistered_raises() -> None:
    with pytest.raises(KeyError):
        Framework.get("missing")


def test_get_empty_name_raises() -> None:
    with pytest.raises(ValueError, match="must not be empty"):
        Framework.get("")


# ---------------------------------------------------------------------------
# Framework.make_component
# ---------------------------------------------------------------------------


def test_make_component_calls_factory() -> None:
    calls: list[dict[str, str]] = []

    def recording_factory(data: dict[str, str]) -> ComponentModel:
        calls.append(data)
        return ComponentModel(name=data["name"], component_type="test")

    fw = Framework.register("pypsa", recording_factory, _import_network)
    fw.make_component({"name": "bus_1"})

    assert calls == [{"name": "bus_1"}]


def test_make_component_returns_component_model() -> None:
    fw = Framework.register("pypsa", _factory, _import_network)
    result = fw.make_component({"name": "gen_1"})
    assert isinstance(result, ComponentModel)
    assert result.name == "gen_1"


def test_make_component_raises_when_no_factory() -> None:
    """A Framework built directly (not via register) has no factory."""
    fw = Framework(name="bare")
    with pytest.raises(RuntimeError, match="no component factory"):
        fw.make_component({"name": "bus_1"})
