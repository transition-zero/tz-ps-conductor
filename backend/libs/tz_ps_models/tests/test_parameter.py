"""Tests for ParameterType and ValueType."""

from __future__ import annotations

from typing import Any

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

    def build_component(self, data: dict[str, Any]) -> ComponentModel:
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


def test_a_constant_holding_other_than_one_value_is_refused() -> None:
    # Unlike a series, this needs no network to judge: a constant is one value by
    # definition, so nothing is gained by deferring it to save or solve.
    from tz_ps_models.parameter import Parameter, ValueKind

    # Pydantic wraps an error raised inside a validator, so the typed class is
    # lost at construction.
    with pytest.raises(ValueError, match="holds exactly one"):
        Parameter(attribute="OperationalLife", value_kind=ValueKind.CONSTANT, values=(1.0, 2.0))


def test_a_retired_field_on_the_wire_is_refused() -> None:
    """A stored parameter carrying `coordinates` is refused, not quietly stripped.

    Coordinates were removed from the model. Pydantic's default is to drop an
    undeclared key, which would let a network saved before the removal load
    without them and be written back without them, reporting nothing.
    """
    from tz_ps_models.parameter import Parameter

    # Asserted on the error's structure, not by matching text: pydantic echoes the
    # input into its message, so a text match could be satisfied by the word
    # appearing in the payload rather than by the key being refused.
    with pytest.raises(ValidationError) as refused:
        Parameter.model_validate(
            {"attribute": "p_max_pu", "values": [0.5, 0.6], "coordinates": {"region": "R1"}}
        )

    (error,) = refused.value.errors()
    assert error["type"] == "extra_forbidden"
    assert error["loc"] == ("coordinates",)


def test_the_current_wire_shape_still_loads() -> None:
    # The other half of refusing extras: both kinds a parameter can be must still
    # round-trip, including a series, whose value_kind is omitted from the wire.
    from tz_ps_models.parameter import Parameter, ValueKind

    series = Parameter.model_validate({"attribute": "p_max_pu", "values": [0.5, 0.6]})
    constant = Parameter.model_validate(
        {"attribute": "marginal_cost", "value_kind": "constant", "values": [10.0]}
    )

    assert series.value_kind is ValueKind.SERIES and series.values == (0.5, 0.6)
    assert constant.value_kind is ValueKind.CONSTANT and constant.values == (10.0,)


def test_model_copy_revalidates_the_whole_parameter() -> None:
    from tz_ps_models.parameter import Parameter, ValueKind

    constant = Parameter(attribute="OperationalLife", value_kind=ValueKind.CONSTANT, values=(30.0,))

    with pytest.raises(ValueError, match="holds exactly one"):
        constant.model_copy(update={"values": ()})

    with pytest.raises(ValueError):
        constant.model_copy(update={"value_kind": "not-a-kind"})
