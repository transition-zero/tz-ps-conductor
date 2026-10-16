from __future__ import annotations

import logging
from typing import Any

import pytest
from tz_ps_http.results import build_outputs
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
    @property
    def name(self) -> str:
        return FRAMEWORK_NAME

    @property
    def component_types(self) -> tuple[ComponentType, ...]:
        return (
            ComponentType(
                name="Widget",
                url_token="widgets",
                framework_name=FRAMEWORK_NAME,
                parameter_types=(
                    ParameterType(
                        name="capacity_opt",
                        framework_name=FRAMEWORK_NAME,
                        value_type=ValueType.FLOAT,
                        display_name="Capacity Opt",
                        is_output_field=True,
                    ),
                ),
            ),
        )

    def build_component(self, data: dict[str, Any]) -> ComponentModel:
        raise NotImplementedError("`build_component` not implemented")

    def import_network(self, network: Any, *, name: str | None = None) -> NetworkModel:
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
    result = RunResult(
        framework_name="nobody-registered",
        timesteps=("now",),
        result_parameters={_WIDGET: (_constant("capacity_opt", 7.0),)},
    )

    assert build_outputs(result) == {}


def test_a_whole_horizon_output_is_repeated_across_the_snapshots(widget_framework: None) -> None:
    result = _widget_ran(_constant("capacity_opt", 7.0))

    assert build_outputs(result) == {"widgets": {"capacity_opt": {"w1": [7.0, 7.0]}}}


def test_non_finite_outputs_are_logged_once_per_read_with_a_count(
    widget_framework: None, caplog: pytest.LogCaptureFixture
) -> None:
    result = _widget_ran(
        _constant("capacity_opt", "NaN"),
        _constant("other_opt", "Infinity"),
        _constant("third_opt", "-Infinity"),
    )

    with caplog.at_level(logging.INFO, logger="tz_ps_http.results"):
        build_outputs(result)

    assert [record.getMessage() for record in caplog.records] == [
        "dropped 3 non-finite outputs, first widgets.capacity_opt of 'w1'"
    ]
