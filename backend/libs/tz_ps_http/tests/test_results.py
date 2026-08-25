from __future__ import annotations

from typing import Any

import pytest
from tz_ps_http.results import _number_of, outputs_of
from tz_ps_models import (
    ComponentKey,
    ComponentModel,
    ComponentType,
    Framework,
    NetworkModel,
    Parameter,
    ParameterType,
    RunResult,
    ValueType,
)
from tz_ps_models.parameter import ValueKind

FRAMEWORK_NAME = "stub-fw"
_WIDGET = ComponentKey(name="w1", component_type="Widget")


class _StubFramework(Framework):
    """Declares one component type whose only output is a whole-horizon scalar."""

    @property
    def name(self) -> str:
        return FRAMEWORK_NAME

    @property
    def component_types(self) -> tuple[ComponentType, ...]:
        return (
            ComponentType(
                name="Widget",
                list_name="widgets",
                framework_name=FRAMEWORK_NAME,
                expanded_output_pattern=r"^flow[2-9]$",
                parameter_types=(
                    ParameterType(
                        name="capacity_opt",
                        framework_name=FRAMEWORK_NAME,
                        value_type=ValueType.FLOAT,
                        display_name="Capacity Opt",
                        supports_series=False,
                        is_output_field=True,
                    ),
                ),
            ),
        )

    def make_component(self, data: dict[str, Any]) -> ComponentModel:
        raise NotImplementedError("`make_component` not implemented")

    def import_network(self, network: Any) -> NetworkModel:
        raise NotImplementedError("`import_network` not implemented")


@pytest.fixture
def widget_framework(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr("tz_ps_models.framework._frameworks", {FRAMEWORK_NAME: _StubFramework()})


def _widget_ran(*parameters: Parameter) -> RunResult:
    return RunResult(
        framework_name=FRAMEWORK_NAME,
        timesteps=("now", "later"),
        result_parameters={_WIDGET: parameters},
    )


def _constant(attribute: str, value: Any) -> Parameter:
    return Parameter(attribute=attribute, value_kind=ValueKind.CONSTANT, values=(value,))


def test_a_result_on_an_unregistered_framework_reports_no_outputs(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr("tz_ps_models.framework._frameworks", {})

    assert outputs_of(RunResult(framework_name="nobody-registered")) == {}


@pytest.mark.parametrize("value", [float("inf"), float("-inf"), float("nan")])
def test_a_non_finite_float_is_not_a_number(value: float) -> None:
    # JSONResponse raises on each of these, so checking the sentinel string alone is not
    # enough - that guard belongs to the solver's package, not to this one.
    assert _number_of(value) is None


def test_a_whole_horizon_output_is_repeated_across_the_snapshots(widget_framework: None) -> None:
    result = _widget_ran(_constant("capacity_opt", 7.0))

    assert outputs_of(result) == {"widgets": {"capacity_opt": {"w1": [7.0, 7.0]}}}


def test_a_per_snapshot_output_is_reported_as_it_was_solved(widget_framework: None) -> None:
    result = _widget_ran(Parameter(attribute="capacity_opt", values=(7.0, 8.0)))

    assert outputs_of(result) == {"widgets": {"capacity_opt": {"w1": [7.0, 8.0]}}}


def test_a_non_finite_output_is_left_out(widget_framework: None) -> None:
    assert outputs_of(_widget_ran(_constant("capacity_opt", "NaN"))) == {}


def test_a_component_that_produced_nothing_is_left_out(widget_framework: None) -> None:
    assert outputs_of(_widget_ran()) == {}


def test_an_output_only_the_component_can_name_is_reported(widget_framework: None) -> None:
    # A widget grows a port per instance, so no parameter type reaches "flow2".
    result = _widget_ran(_constant("capacity_opt", 7.0), _constant("flow2", -3.0))

    assert outputs_of(result)["widgets"]["flow2"] == {"w1": [-3.0, -3.0]}


def test_an_input_the_pattern_does_not_match_stays_out_of_the_outputs(
    widget_framework: None,
) -> None:
    assert outputs_of(_widget_ran(_constant("flow_limit", 5.0))) == {}


def test_an_output_held_at_coordinates_stays_out_of_the_outputs(widget_framework: None) -> None:
    # The body keys a series by component alone, so there is nowhere to say which
    # coordinates this one is for.
    held_at_coordinates = Parameter(
        attribute="capacity_opt",
        coordinates=(("region", "north"),),
        value_kind=ValueKind.CONSTANT,
        values=(7.0,),
    )

    assert outputs_of(_widget_ran(held_at_coordinates)) == {}
