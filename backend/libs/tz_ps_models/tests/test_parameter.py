"""Tests for ParameterType and ValueType."""

from __future__ import annotations

from typing import Any, cast

import pytest
from pydantic import ValidationError
from tz_ps_models.component import ComponentModel
from tz_ps_models.errors import UnknownFrameworkError
from tz_ps_models.framework import Framework
from tz_ps_models.network import NetworkModel
from tz_ps_models.parameter import ParameterType, ValueType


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
    with pytest.raises(UnknownFrameworkError, match="not registered"):
        _ = p.framework


def test_coordinates_identify_a_parameter_regardless_of_how_they_were_written() -> None:
    from tz_ps_models.parameter import coordinates_key, normalise_coordinates

    written_plainly = normalise_coordinates({"region": "R1", "fuel": "NG"})
    reordered = normalise_coordinates({"fuel": "NG", "region": "R1"})
    upper_cased_names = normalise_coordinates({"REGION": "R1", "FUEL": "NG"})
    lower_cased_value = normalise_coordinates({"region": "R1", "fuel": "ng"})

    assert coordinates_key(written_plainly) == coordinates_key(reordered)
    assert coordinates_key(written_plainly) == coordinates_key(upper_cased_names)
    # Values are meaningful as written: NG and ng may be different fuels.
    assert coordinates_key(written_plainly) != coordinates_key(lower_cased_value)


def test_coordinate_names_that_collide_on_case_are_refused() -> None:
    from tz_ps_models.errors import CoordinateCollisionError
    from tz_ps_models.parameter import normalise_coordinates

    with pytest.raises(CoordinateCollisionError, match="region"):
        normalise_coordinates({"region": "R1", "REGION": "R2"})


def test_a_coordinate_value_that_is_not_a_string_is_refused() -> None:
    from tz_ps_models.errors import CoordinateCollisionError
    from tz_ps_models.parameter import normalise_coordinates

    # str(None) would make a missing value into the real coordinate "None", and
    # a row genuinely naming "None" would then collide with it.
    # cast: the annotation forbids this, but wire data is not type-checked and
    # a missing value is exactly what arrives from a sparse source.
    with pytest.raises((CoordinateCollisionError, ValueError), match="region"):
        normalise_coordinates(cast(Any, {"region": None}))


def test_model_copy_normalises_coordinates_it_is_given() -> None:
    # model_copy(update=...) is how this project updates a frozen model, so a
    # caller reaching for it must not end up with a parameter whose coordinates
    # disagree with the key it is stored under.
    from tz_ps_models.parameter import Parameter

    original = Parameter(attribute="CapitalCost", values=(1.0,), coordinates=(("region", "R1"),))
    copied = original.model_copy(update={"coordinates": (("REGION", "R1"),)})

    assert copied.coordinates == (("region", "R1"),)


def test_a_constant_holding_other_than_one_value_is_refused() -> None:
    # Unlike a series, this needs no network to judge: a constant is one value by
    # definition, so nothing is gained by deferring it to save or solve.
    from tz_ps_models.parameter import Parameter, ValueKind

    # Pydantic wraps an error raised inside a validator, so the typed class is
    # lost at construction - as it already is for a coordinate collision.
    with pytest.raises(ValueError, match="holds exactly one"):
        Parameter(attribute="OperationalLife", value_kind=ValueKind.CONSTANT, values=(1.0, 2.0))


def test_model_copy_revalidates_the_whole_parameter() -> None:
    from tz_ps_models.parameter import Parameter, ValueKind

    constant = Parameter(attribute="OperationalLife", value_kind=ValueKind.CONSTANT, values=(30.0,))

    with pytest.raises(ValueError, match="holds exactly one"):
        constant.model_copy(update={"values": ()})

    with pytest.raises(ValueError):
        constant.model_copy(update={"value_kind": "not-a-kind"})
