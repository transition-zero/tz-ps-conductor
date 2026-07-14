"""Tests for ComponentKey and ComponentModel."""

from __future__ import annotations

import pytest
from pydantic import ValidationError
from tz_ps_dw_models.component import ComponentKey, ComponentModel

# ---------------------------------------------------------------------------
# A minimal subclass with optional fields to exercise to_wire's exclude logic.
# ---------------------------------------------------------------------------


class _BusLike(ComponentModel):
    v_nom: float | None = None
    carrier: str | None = None


# ---------------------------------------------------------------------------
# ComponentKey
# ---------------------------------------------------------------------------


def test_component_key_fields() -> None:
    key = ComponentKey(name="bus_1", component_type="Bus")
    assert key.name == "bus_1"
    assert key.component_type == "Bus"


def test_component_key_is_hashable() -> None:
    key = ComponentKey(name="bus_1", component_type="Bus")
    assert {key} == {ComponentKey(name="bus_1", component_type="Bus")}


def test_component_key_equality() -> None:
    assert ComponentKey("bus_1", "Bus") == ComponentKey("bus_1", "Bus")
    assert ComponentKey("bus_1", "Bus") != ComponentKey("bus_2", "Bus")
    assert ComponentKey("bus_1", "Bus") != ComponentKey("bus_1", "Generator")


def test_component_key_is_unpackable() -> None:
    name, component_type = ComponentKey(name="gen_1", component_type="Generator")
    assert name == "gen_1"
    assert component_type == "Generator"


def test_component_key_usable_as_dict_key() -> None:
    d: dict[ComponentKey, int] = {ComponentKey("bus_1", "Bus"): 1}
    assert d[ComponentKey("bus_1", "Bus")] == 1


# ---------------------------------------------------------------------------
# ComponentModel — construction
# ---------------------------------------------------------------------------


def test_valid_construction() -> None:
    c = ComponentModel(name="bus_1", component_type="Bus")
    assert c.name == "bus_1"
    assert c.component_type == "Bus"


def test_empty_name_rejected() -> None:
    with pytest.raises(ValidationError, match="name must be non-empty"):
        ComponentModel(name="", component_type="Bus")


def test_whitespace_only_name_rejected() -> None:
    with pytest.raises(ValidationError, match="name must be non-empty"):
        ComponentModel(name="   ", component_type="Bus")


def test_leading_whitespace_name_rejected() -> None:
    with pytest.raises(ValidationError, match="leading/trailing whitespace"):
        ComponentModel(name=" bus_1", component_type="Bus")


def test_trailing_whitespace_name_rejected() -> None:
    with pytest.raises(ValidationError, match="leading/trailing whitespace"):
        ComponentModel(name="bus_1 ", component_type="Bus")


def test_invalid_name_assignment_rejected() -> None:
    c = ComponentModel(name="bus_1", component_type="Bus")
    with pytest.raises(ValidationError, match="name must be non-empty"):
        c.name = ""


# ---------------------------------------------------------------------------
# ComponentModel — component_key
# ---------------------------------------------------------------------------


def test_component_key_matches_fields() -> None:
    c = ComponentModel(name="bus_1", component_type="Bus")
    assert c.component_key == ComponentKey(name="bus_1", component_type="Bus")


def test_component_key_is_component_key_instance() -> None:
    c = ComponentModel(name="bus_1", component_type="Bus")
    assert isinstance(c.component_key, ComponentKey)


# ---------------------------------------------------------------------------
# ComponentModel — to_wire
# ---------------------------------------------------------------------------


def test_to_wire_always_includes_identity_fields() -> None:
    c = ComponentModel(name="bus_1", component_type="Bus")
    wire = c.to_wire()
    assert wire["name"] == "bus_1"
    assert wire["component_type"] == "Bus"


def test_to_wire_excludes_unset_optional_fields() -> None:
    c = _BusLike(name="bus_1", component_type="Bus")
    wire = c.to_wire()
    assert "v_nom" not in wire
    assert "carrier" not in wire


def test_to_wire_includes_explicitly_set_fields() -> None:
    c = _BusLike(name="bus_1", component_type="Bus", v_nom=110.0)
    wire = c.to_wire()
    assert wire["v_nom"] == 110.0


def test_to_wire_excludes_fields_set_to_none() -> None:
    c = _BusLike(name="bus_1", component_type="Bus", v_nom=None)
    wire = c.to_wire()
    assert "v_nom" not in wire


def test_to_wire_returns_dict() -> None:
    c = ComponentModel(name="bus_1", component_type="Bus")
    assert isinstance(c.to_wire(), dict)
