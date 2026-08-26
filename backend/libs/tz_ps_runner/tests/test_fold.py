"""Folding what a solve produced back onto the network it solved."""

from __future__ import annotations

from typing import Any

import pytest
from tz_ps_models import (
    ComponentKey,
    ComponentModel,
    ComponentType,
    FailureReason,
    Framework,
    NetworkModel,
    NetworkStatus,
    Outcome,
    RunResult,
)
from tz_ps_models.parameter import Parameter, ParameterType, ValueType
from tz_ps_models.run_result import OBJECTIVE, SOLVE_TIME, RunAttribute
from tz_ps_runner.fold import apply_results, results_of, status_of

GAS = ComponentKey(name="gas", component_type="generator")


def _parameter_type(name: str, *, is_output: bool) -> ParameterType:
    return ParameterType(
        name=name,
        framework_name="solving_fw",
        value_type=ValueType.FLOAT,
        supports_series=True,
        display_name=name,
        is_output_field=is_output,
    )


class SolvingFramework(Framework):
    @property
    def name(self) -> str:
        return "solving_fw"

    @property
    def component_types(self) -> tuple[ComponentType, ...]:
        return (
            ComponentType(
                name="generator",
                framework_name="solving_fw",
                list_name="generators",
                parameter_types=(
                    _parameter_type("p", is_output=True),
                    _parameter_type("p_max_pu", is_output=False),
                ),
            ),
        )

    def make_component(self, data: dict[str, Any]) -> ComponentModel:
        return ComponentModel(**data)

    def import_network(self, network: Any) -> NetworkModel:
        raise NotImplementedError


@pytest.fixture(autouse=True)
def framework(monkeypatch: pytest.MonkeyPatch) -> Framework:
    monkeypatch.setattr("tz_ps_models.framework._frameworks", {})
    return Framework.register(SolvingFramework())


@pytest.fixture()
def solved_input() -> NetworkModel:
    network = NetworkModel(name="baseline", framework_name="solving_fw", timesteps=("t1", "t2"))
    generator = ComponentModel(name="gas", component_type="generator")
    network.add_or_replace(generator)
    generator.set_parameter(
        Parameter(attribute="p_max_pu", values=(0.1, 0.2)), capable=frozenset({"p_max_pu", "p"})
    )
    return network


def _result() -> RunResult:
    return RunResult(
        framework_name="solving_fw",
        timesteps=("t1", "t2"),
        attributes=(RunAttribute(name=OBJECTIVE, value=1234.5),),
        result_parameters={GAS: (Parameter(attribute="p", values=(5.0, 6.0)),)},
    )


class TestApplyResults:
    def test_the_output_lands_on_its_component(self, solved_input: NetworkModel) -> None:
        solved = apply_results(solved_input, _result())

        parameters = solved.get(GAS).parameters  # type: ignore[union-attr]
        assert {p.attribute: p.values for p in parameters}["p"] == (5.0, 6.0)

    def test_the_inputs_are_left_alone(self, solved_input: NetworkModel) -> None:
        solved = apply_results(solved_input, _result())

        parameters = solved.get(GAS).parameters  # type: ignore[union-attr]
        assert {p.attribute: p.values for p in parameters}["p_max_pu"] == (0.1, 0.2)

    def test_a_run_level_number_becomes_network_metadata(self, solved_input: NetworkModel) -> None:
        solved = apply_results(solved_input, _result())

        assert solved.metadata[OBJECTIVE] == 1234.5

    def test_the_network_reports_that_it_succeeded(self, solved_input: NetworkModel) -> None:
        assert apply_results(solved_input, _result()).status is NetworkStatus.SUCCEEDED

    def test_the_network_it_solved_is_not_changed(self, solved_input: NetworkModel) -> None:
        # The caller still holds the input; folding must not edit it under them, which
        # would also clear the results through the edit hooks.
        apply_results(solved_input, _result())

        assert solved_input.status is NetworkStatus.NOT_RUN
        assert solved_input.metadata == {}

    def test_a_result_for_a_component_the_network_lost_is_skipped(
        self, solved_input: NetworkModel
    ) -> None:
        result = RunResult(
            framework_name="solving_fw",
            timesteps=("t1", "t2"),
            result_parameters={
                ComponentKey(name="wind", component_type="generator"): (
                    Parameter(attribute="p", values=(1.0, 2.0)),
                )
            },
        )

        assert apply_results(solved_input, result).get(GAS) is not None

    def test_every_run_attribute_is_carried(self, solved_input: NetworkModel) -> None:
        result = RunResult(
            framework_name="solving_fw",
            timesteps=("t1", "t2"),
            attributes=(
                RunAttribute(name=OBJECTIVE, value=1.0),
                RunAttribute(name=SOLVE_TIME, value=4.2),
            ),
        )

        assert apply_results(solved_input, result).metadata == {OBJECTIVE: 1.0, SOLVE_TIME: 4.2}


class TestStatusOf:
    def test_a_success_succeeded(self) -> None:
        assert status_of(Outcome.success()) is NetworkStatus.SUCCEEDED

    def test_an_infeasible_solve_is_infeasible(self) -> None:
        outcome = Outcome.failure(FailureReason.INFEASIBLE)
        assert status_of(outcome) is NetworkStatus.INFEASIBLE

    @pytest.mark.parametrize(
        "reason", [reason for reason in FailureReason if reason is not FailureReason.INFEASIBLE]
    )
    def test_every_other_failure_is_failed(self, reason: FailureReason) -> None:
        # INVALID is deliberately unreachable from here: a model the framework refuses is
        # refused by validate_values before a run exists, so no outcome carries it.
        # UNKNOWN is the one reason that insists on a detail.
        outcome = Outcome.failure(reason, detail="why" if reason is FailureReason.UNKNOWN else None)
        assert status_of(outcome) is NetworkStatus.FAILED


class TestResultsOf:
    """The inverse of apply_results: reading an authored version back as the result it
    carries, so the results endpoint keeps its shape while its source changes."""

    def test_the_objective_comes_back(self, solved_input: NetworkModel) -> None:
        read = results_of(apply_results(solved_input, _result()))

        assert read.attribute(OBJECTIVE) == 1234.5

    def test_an_output_comes_back(self, solved_input: NetworkModel) -> None:
        read = results_of(apply_results(solved_input, _result()))

        assert read.result_parameters[GAS][0].attribute == "p"
        assert read.result_parameters[GAS][0].values == (5.0, 6.0)

    def test_an_input_is_not_reported_as_a_result(self, solved_input: NetworkModel) -> None:
        read = results_of(apply_results(solved_input, _result()))

        assert [p.attribute for p in read.result_parameters[GAS]] == ["p"]

    def test_the_framework_and_timesteps_come_back(self, solved_input: NetworkModel) -> None:
        read = results_of(apply_results(solved_input, _result()))

        assert read.framework_name == "solving_fw"
        assert read.timesteps == ("t1", "t2")

    def test_a_network_that_declared_no_axis_reports_the_one_it_was_solved_on(self) -> None:
        # The solver chooses the axis when the network declares none, and the authored
        # version has to carry it or the series it holds index nothing.
        network = NetworkModel(name="baseline", framework_name="solving_fw")

        solved = apply_results(network, _result())

        assert solved.timesteps == ("t1", "t2")
        assert results_of(solved).timesteps == ("t1", "t2")

    def test_a_network_keeps_the_axis_it_declared(self, solved_input: NetworkModel) -> None:
        assert apply_results(solved_input, _result()).timesteps == ("t1", "t2")
