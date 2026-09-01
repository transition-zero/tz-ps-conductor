from __future__ import annotations

from typing import Any

import pytest
from tz_ps_http.results import outputs_of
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
    # Reachable only from a deployment that dropped the framework, so no scenario can
    # build it: a network cannot be created on a framework nobody registers.
    monkeypatch.setattr("tz_ps_models.framework._frameworks", {})
    result = RunResult(
        framework_name="nobody-registered",
        timesteps=("now",),
        result_parameters={_WIDGET: (_constant("capacity_opt", 7.0),)},
    )

    assert outputs_of(result) == {}


def test_a_whole_horizon_output_is_repeated_across_the_snapshots(widget_framework: None) -> None:
    result = _widget_ran(_constant("capacity_opt", 7.0))

    assert outputs_of(result) == {"widgets": {"capacity_opt": {"w1": [7.0, 7.0]}}}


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
