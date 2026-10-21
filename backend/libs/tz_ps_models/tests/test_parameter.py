"""Tests for ParameterType and ValueType."""

from __future__ import annotations

from typing import Any

import pytest
from pydantic import ValidationError
from tz_ps_models.component import ComponentModel
from tz_ps_models.errors import (
    BreakpointOrderError,
    MalformedParameterError,
    UnknownFrameworkError,
)
from tz_ps_models.framework import Framework
from tz_ps_models.network import NetworkModel
from tz_ps_models.parameter import Parameter, ParameterType, ValueKind, ValueType
from tz_ps_models.values import normalise_curve


class _MockFramework(Framework):
    def __init__(self, name: str) -> None:
        self._name = name

    @property
    def name(self) -> str:
        return self._name

    def build_component(self, data: dict[str, Any]) -> ComponentModel:
        return ComponentModel(name=data["name"], component_type="test")

    def import_network(self, network: Any, *, name: str | None = None) -> NetworkModel:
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

    assert series.value_kind is ValueKind.SERIES and series.values.tolist() == [0.5, 0.6]
    assert constant.value_kind is ValueKind.CONSTANT and constant.values.tolist() == [10.0]


def test_model_copy_revalidates_the_whole_parameter() -> None:
    from tz_ps_models.parameter import Parameter, ValueKind

    constant = Parameter(attribute="OperationalLife", value_kind=ValueKind.CONSTANT, values=(30.0,))

    with pytest.raises(ValueError, match="holds exactly one"):
        constant.model_copy(update={"values": ()})

    with pytest.raises(ValueError):
        constant.model_copy(update={"value_kind": "not-a-kind"})


class TestABreakpointSpelling:
    """A curve key is read by the same grammar the published schema states, so a
    client that validates against the contract cannot be refused a body the API
    would accept, nor accepted one it would not."""

    @pytest.mark.parametrize("key", ["0", "-1", "+1", "0.5", ".5", "5.", "1e3", "1.5E-3"])
    def test_a_spelling_the_contract_publishes_is_read(self, key: str) -> None:
        x_values, _ = normalise_curve({key: 1.0, "1000": 2.0}, "capital_cost")

        assert x_values[0] == float(key)

    @pytest.mark.parametrize(
        "key", [" 5 ", "1_0", "\t2", "5\n", "inf", "nan", "abc", "1,5", "\u0661"]
    )
    def test_a_spelling_the_contract_refuses_is_refused(self, key: str) -> None:
        # `float` reads all of these; the contract does not publish them, and an
        # underscore is the trap - `float("1_0")` is 10.0, not 1.0.
        with pytest.raises(ValueError, match="not all numbers"):
            normalise_curve({key: 1.0, "1000": 2.0}, "capital_cost")


class TestACurve:
    """A curve is indexed by breakpoint, and each y value is paired with an x.

    ``values`` keeps its meaning as the y values; ``x_values`` holds the
    coordinate each one sits at. Both invariants below need no network to judge,
    so they belong here rather than in ``validate_values``.
    """

    def test_a_curve_holds_its_x_values(self) -> None:
        curve = Parameter(
            attribute="marginal_cost",
            value_kind=ValueKind.CURVE,
            x_values=(0.0, 0.5, 1.0),
            values=(0.0, 30.0, 75.0),
        )

        assert curve.x_values.tolist() == [0.0, 0.5, 1.0]
        assert curve.values.tolist() == [0.0, 30.0, 75.0]

    def test_the_other_kinds_hold_no_x_values(self) -> None:
        constant = Parameter(attribute="p_nom", value_kind=ValueKind.CONSTANT, values=(400.0,))

        assert constant.x_values.size == 0

    def test_a_curve_of_one_breakpoint_is_refused(self) -> None:
        with pytest.raises(ValidationError, match="at least two breakpoints"):
            Parameter(
                attribute="marginal_cost",
                value_kind=ValueKind.CURVE,
                x_values=(0.0,),
                values=(0.0,),
            )

    def test_a_ragged_curve_is_refused(self) -> None:
        with pytest.raises(ValidationError, match="3 x values and 2"):
            Parameter(
                attribute="marginal_cost",
                value_kind=ValueKind.CURVE,
                x_values=(0.0, 0.5, 1.0),
                values=(0.0, 30.0),
            )

    def test_x_values_that_do_not_increase_are_refused(self) -> None:
        # PyPSA sorts the rows on import, so a curve stored out of order saves
        # here and then means something else there.
        with pytest.raises(ValidationError, match="strictly increasing") as caught:
            Parameter(
                attribute="marginal_cost",
                value_kind=ValueKind.CURVE,
                x_values=(0.0, 1.0, 0.5),
                values=(0.0, 75.0, 30.0),
            )

        # pydantic keeps the raised exception in the error context, so the type
        # this package chose survives the wrapping.
        raised = caught.value.errors()[0]["ctx"]["error"]
        assert isinstance(raised, BreakpointOrderError)

    def test_a_non_finite_x_coordinate_is_refused(self) -> None:
        # `values` keeps a non-finite number as a sentinel string, but an x
        # coordinate has no such spelling: NaN dumps as JSON null and the whole
        # stored network then reads as a corrupt record.
        with pytest.raises(ValidationError, match="finite"):
            Parameter(
                attribute="capital_cost",
                value_kind=ValueKind.CURVE,
                x_values=(float("nan"), 1.0),
                values=(0.0, 1.0),
            )

    def test_an_infinite_x_coordinate_is_refused(self) -> None:
        with pytest.raises(ValidationError, match="finite"):
            Parameter(
                attribute="capital_cost",
                value_kind=ValueKind.CURVE,
                x_values=(0.0, float("inf")),
                values=(0.0, 1.0),
            )

    def test_a_non_finite_y_value_is_refused(self) -> None:
        # `values` keeps a non-finite number as a sentinel string, which is right
        # for a series. A curve is published as an object of number to number, so
        # a sentinel there is a body that violates our own contract and a string
        # handed to the solver.
        with pytest.raises(ValidationError, match="finite"):
            Parameter(
                attribute="capital_cost",
                value_kind=ValueKind.CURVE,
                x_values=(0.0, 1.0),
                values=(float("nan"), 1.0),
            )

    def test_x_values_are_serialised_as_a_list_like_the_values(self) -> None:
        # The two halves of one curve must dump to the same type, or a document
        # compared against one parsed back from JSON differs on the x half only.
        dumped = Parameter(
            attribute="capital_cost",
            value_kind=ValueKind.CURVE,
            x_values=(0.0, 1.0),
            values=(0.0, 2.0),
        ).model_dump(mode="json")

        assert dumped["x_values"] == [0.0, 1.0]
        assert isinstance(dumped["x_values"], list)
        assert isinstance(dumped["values"], list)

    def test_x_values_on_a_series_are_refused(self) -> None:
        with pytest.raises(ValidationError, match="only a curve"):
            Parameter(
                attribute="p_max_pu",
                value_kind=ValueKind.SERIES,
                x_values=(0.0, 1.0),
                values=(0.1, 0.2),
            )


def test_a_constant_carrying_x_values_is_refused_as_malformed() -> None:
    with pytest.raises(ValidationError, match="p_nom") as caught:
        Parameter(attribute="p_nom", value_kind=ValueKind.CONSTANT, x_values=(0.0,), values=(1.0,))

    assert isinstance(caught.value.errors()[0]["ctx"]["error"], MalformedParameterError)
