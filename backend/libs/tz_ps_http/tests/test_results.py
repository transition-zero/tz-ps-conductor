from __future__ import annotations

from typing import Any

import pytest
from tz_ps_http.results import _number_of, outputs_of
from tz_ps_models import (
    ComponentModel,
    ComponentType,
    Framework,
    NetworkModel,
    ParameterType,
    ValueType,
)

FRAMEWORK_NAME = "stub-fw"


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
def solved_widget(monkeypatch: pytest.MonkeyPatch) -> NetworkModel:
    monkeypatch.setattr("tz_ps_models.framework._frameworks", {FRAMEWORK_NAME: _StubFramework()})
    network = NetworkModel(name="baseline", framework_name=FRAMEWORK_NAME)
    network.timesteps = ("now", "later")
    return network


def _component(component_type: str, name: str, **attributes: Any) -> ComponentModel:
    """A component carrying an attribute its type does not declare.

    `**attributes: Any` rather than a literal at the call site: ComponentModel declares
    `unmapped` as a dict, and mypy matches an unpacked mapping against every field, so
    a dict of scalars collides with it.
    """
    return ComponentModel(component_type=component_type, name=name, **attributes)


def test_a_network_on_an_unregistered_framework_reports_no_outputs(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr("tz_ps_models.framework._frameworks", {})
    network = NetworkModel(name="baseline", framework_name="nobody-registered")
    assert outputs_of(network) == {}


@pytest.mark.parametrize("value", [float("inf"), float("-inf"), float("nan")])
def test_a_non_finite_float_is_not_a_number(value: float) -> None:
    # JSONResponse raises on each of these, so checking the sentinel string alone is not
    # enough - that guard belongs to the solver's package, not to this one.
    assert _number_of(value) is None


def test_a_whole_horizon_output_is_repeated_across_the_snapshots(
    solved_widget: NetworkModel,
) -> None:
    solved_widget.add_or_replace(_component("Widget", "w1", capacity_opt=7.0))

    assert outputs_of(solved_widget) == {"widgets": {"capacity_opt": {"w1": [7.0, 7.0]}}}


def test_a_non_finite_output_is_left_out(solved_widget: NetworkModel) -> None:
    solved_widget.add_or_replace(_component("Widget", "w1", capacity_opt="NaN"))

    assert outputs_of(solved_widget) == {}


def test_an_unset_output_is_left_out(solved_widget: NetworkModel) -> None:
    solved_widget.add_or_replace(ComponentModel(component_type="Widget", name="w1"))

    assert outputs_of(solved_widget) == {}


def test_an_output_only_the_component_can_name_is_reported(
    solved_widget: NetworkModel,
) -> None:
    # A widget grows a port per instance, so no parameter type reaches "flow2".
    widget = _component("Widget", "w1", capacity_opt=7.0)
    widget.flow2 = -3.0
    solved_widget.add_or_replace(widget)

    assert outputs_of(solved_widget)["widgets"]["flow2"] == {"w1": [-3.0, -3.0]}


def test_an_input_the_pattern_does_not_match_stays_out_of_the_outputs(
    solved_widget: NetworkModel,
) -> None:
    widget = _component("Widget", "w1", flow_limit=5.0)
    solved_widget.add_or_replace(widget)

    assert outputs_of(solved_widget) == {}
