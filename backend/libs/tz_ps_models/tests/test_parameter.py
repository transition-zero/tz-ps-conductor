"""Tests for ParameterType and ValueType."""

from __future__ import annotations

from typing import Any

import pytest
from pydantic import ValidationError
from tz_ps_models.component import ComponentModel
from tz_ps_models.errors import CoordinateCollisionError
from tz_ps_models.framework import Framework
from tz_ps_models.network import NetworkModel
from tz_ps_models.parameter import Parameter, ParameterType, ValueType


class _MockFramework(Framework):
    def __init__(self, name: str) -> None:
        self._name = name

    @property
    def name(self) -> str:
        return self._name

    def make_component(self, data: dict[str, Any]) -> ComponentModel:
        return ComponentModel(name=data["name"], component_type="test")

    def import_network(self, network: Any) -> NetworkModel:
        raise NotImplementedError("`import_network` not implemented")


@pytest.fixture(autouse=True)
def _clear_framework_registry(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr("tz_ps_models.framework._frameworks", {})


def _parameter_type(**overrides: object) -> ParameterType:
    fields: dict[str, object] = {
        "name": "p_nom",
        "framework_name": "pypsa",
        "value_type": ValueType.FLOAT,
        "display_name": "Nominal Power",
        "is_output_field": False,
        **overrides,
    }
    return ParameterType(**fields)  # type: ignore[arg-type]


# ---------------------------------------------------------------------------
# ValueType
# ---------------------------------------------------------------------------


def test_value_type_members() -> None:
    assert ValueType.BOOL.value == "bool"
    assert ValueType.INT.value == "int"
    assert ValueType.FLOAT.value == "float"
    assert ValueType.STRING.value == "string"


# ---------------------------------------------------------------------------
# ParameterType — construction
# ---------------------------------------------------------------------------


def test_construction_sets_fields() -> None:
    p = _parameter_type()
    assert p.name == "p_nom"
    assert p.framework_name == "pypsa"
    assert p.value_type == ValueType.FLOAT
    assert p.display_name == "Nominal Power"
    assert p.is_output_field is False


def test_description_defaults_to_empty_string() -> None:
    p = _parameter_type()
    assert p.description == ""


def test_description_can_be_set() -> None:
    p = _parameter_type(description="The nominal power of the component")
    assert p.description == "The nominal power of the component"


def test_value_type_accepts_plain_string() -> None:
    p = _parameter_type(value_type="bool")
    assert p.value_type == ValueType.BOOL


def test_invalid_value_type_rejected() -> None:
    with pytest.raises(ValidationError):
        _parameter_type(value_type="not-a-type")


def test_empty_name_rejected() -> None:
    with pytest.raises(ValidationError, match="name must be non-empty"):
        _parameter_type(name="")


def test_extra_fields_rejected() -> None:
    with pytest.raises(ValidationError, match="Extra inputs are not permitted"):
        _parameter_type(unexpected="value")


# ---------------------------------------------------------------------------
# ParameterType — framework
# ---------------------------------------------------------------------------


def test_framework_returns_registered_framework() -> None:
    fw = Framework.register(_MockFramework("pypsa"))
    p = _parameter_type(framework_name="pypsa")
    assert p.framework is fw


def test_framework_raises_for_unregistered_framework() -> None:
    p = _parameter_type(framework_name="unknown")
    with pytest.raises(KeyError, match="not registered"):
        _ = p.framework


# ---------------------------------------------------------------------------
# Parameter - coordinates and their canonical key
# ---------------------------------------------------------------------------


def test_uncoordinated_parameter_keys_empty() -> None:
    """A parameter with no coordinates keeps the identity it has today."""
    plain = Parameter(attribute="p_max_pu", values=(0.1, 0.2))
    explicit = Parameter(attribute="p_max_pu", values=(0.1, 0.2), coordinates=())

    assert plain.coordinates == ()
    assert explicit.coordinates == ()
    assert plain.coordinates_key == ""
    assert explicit.coordinates_key == ""
    assert plain == explicit
    assert {plain: "usable as a dict key"}[explicit] == "usable as a dict key"


def test_different_coordinates_key_differently() -> None:
    """Parameters differing only in their coordinates are distinct."""
    id_slice = Parameter(
        attribute="capacityfactor", values=(0.1,), coordinates=(("timeslice", "ID"),)
    )
    in_slice = Parameter(
        attribute="capacityfactor", values=(0.1,), coordinates=(("timeslice", "IN"),)
    )

    assert id_slice.coordinates_key != in_slice.coordinates_key
    assert id_slice.coordinates_key != ""
    assert in_slice.coordinates_key != ""
    assert len({id_slice, in_slice}) == 2


def test_coordinates_key_is_order_independent() -> None:
    """The key does not depend on the order the pairs were given."""
    one_way = Parameter(
        attribute="inputactivityratio", values=(1.0,), coordinates=(("fuel", "DSL"), ("mode", "1"))
    )
    other_way = Parameter(
        attribute="inputactivityratio", values=(1.0,), coordinates=(("mode", "1"), ("fuel", "DSL"))
    )

    assert one_way.coordinates_key == other_way.coordinates_key
    assert one_way == other_way


def test_coordinates_key_is_collision_safe() -> None:
    """Members containing the key's own punctuation do not collide.

    A ``k=v|k=v`` join would flatten both of these to ``a=x|b=y``.
    """
    joined = Parameter(attribute="cf", values=(1.0,), coordinates=(("a", "x|b=y"),))
    split = Parameter(attribute="cf", values=(1.0,), coordinates=(("a", "x"), ("b", "y")))

    assert joined.coordinates_key != split.coordinates_key


def test_case_colliding_coordinate_names_are_rejected() -> None:
    """Names differing only in case are rejected, not merged."""
    with pytest.raises(ValidationError) as excinfo:
        Parameter(attribute="cf", values=(1.0,), coordinates=(("Fuel", "DSL"), ("fuel", "NG")))

    assert isinstance(excinfo.value.errors()[0]["ctx"]["error"], CoordinateCollisionError)
    assert "Fuel" in str(excinfo.value)


# ---------------------------------------------------------------------------
# Value kind - how many values a parameter holds
# ---------------------------------------------------------------------------


@pytest.mark.parametrize(
    ("declared", "expected"),
    [
        ({}, "series"),
        ({"value_kind": "series"}, "series"),
        ({"value_kind": "constant"}, "constant"),
    ],
)
def test_kind_defaults_to_series(declared: dict[str, Any], expected: str) -> None:
    """A parameter is a series unless it says otherwise."""
    assert Parameter(attribute="cf", values=(0.1,), **declared).value_kind == expected
