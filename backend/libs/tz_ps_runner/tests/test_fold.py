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
from tz_ps_runner.fold import apply_results, status_of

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
        solved = apply_results(solved_input, _result(), Outcome.success())

        parameters = solved.get(GAS).parameters  # type: ignore[union-attr]
        assert {p.attribute: p.values for p in parameters}["p"] == (5.0, 6.0)

    def test_the_inputs_are_left_alone(self, solved_input: NetworkModel) -> None:
        solved = apply_results(solved_input, _result(), Outcome.success())

        parameters = solved.get(GAS).parameters  # type: ignore[union-attr]
        assert {p.attribute: p.values for p in parameters}["p_max_pu"] == (0.1, 0.2)

    def test_a_run_level_number_becomes_network_metadata(self, solved_input: NetworkModel) -> None:
        solved = apply_results(solved_input, _result(), Outcome.success())

        assert solved.metadata[OBJECTIVE] == 1234.5

    def test_the_version_reports_the_outcome_that_authored_it(
        self, solved_input: NetworkModel
    ) -> None:
        infeasible = Outcome.failure(FailureReason.INFEASIBLE)

        assert apply_results(solved_input, _result(), infeasible).status is NetworkStatus.INFEASIBLE

    def test_a_network_keeps_the_axis_it_declared(self) -> None:
        network = NetworkModel(name="baseline", framework_name="solving_fw", timesteps=("a", "b"))

        assert apply_results(network, _result(), Outcome.success()).timesteps == ("a", "b")

    def test_the_network_it_solved_is_not_changed(self, solved_input: NetworkModel) -> None:
        # The caller still holds the input; folding must not edit it under them, which
        # would also clear the results through the edit hooks.
        apply_results(solved_input, _result(), Outcome.success())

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

        assert apply_results(solved_input, result, Outcome.success()).get(GAS) is not None

    def test_every_run_attribute_is_carried(self, solved_input: NetworkModel) -> None:
        result = RunResult(
            framework_name="solving_fw",
            timesteps=("t1", "t2"),
            attributes=(
                RunAttribute(name=OBJECTIVE, value=1.0),
                RunAttribute(name=SOLVE_TIME, value=4.2),
            ),
        )

        assert apply_results(solved_input, result, Outcome.success()).metadata == {
            OBJECTIVE: 1.0,
            SOLVE_TIME: 4.2,
        }

    def test_a_previous_solves_output_does_not_survive_the_next(
        self, solved_input: NetworkModel
    ) -> None:
        """A solver that hands its series over as parquet names no 'p' here, and the
        store appends what it wrote: keeping the old 'p' would store the attribute
        twice, and a document naming one attribute twice cannot be read back."""
        once = apply_results(solved_input, _result(), Outcome.success())
        handed_over = RunResult(
            framework_name="solving_fw",
            timesteps=("t1", "t2"),
            attributes=(RunAttribute(name=OBJECTIVE, value=1.0),),
        )

        twice = apply_results(once, handed_over, Outcome.success())

        parameters = twice.get(GAS).parameters  # type: ignore[union-attr]
        assert [p.attribute for p in parameters] == ["p_max_pu"]


class TestAFailedRunsVersion:
    def test_the_outputs_are_gone(self, solved_input: NetworkModel) -> None:
        solved = apply_results(solved_input, _result(), Outcome.success())
        empty = RunResult(framework_name="solving_fw")

        cleared = apply_results(solved, empty, Outcome.failure(FailureReason.INFEASIBLE))

        parameters = cleared.get(GAS).parameters  # type: ignore[union-attr]
        assert [p.attribute for p in parameters] == ["p_max_pu"]

    def test_the_network_it_was_given_is_not_changed(self, solved_input: NetworkModel) -> None:
        solved = apply_results(solved_input, _result(), Outcome.success())

        apply_results(solved, RunResult(framework_name="solving_fw"), Outcome.success())

        assert solved.status is NetworkStatus.SUCCEEDED


class TestAnInputASolverReports:
    def test_it_does_not_become_the_networks_own(self, solved_input: NetworkModel) -> None:
        # A solver reads its results off frames carrying the inputs too. Stored, the
        # reported p_max_pu would replace the network's, and clear_results only drops
        # outputs, so no later edit would take it back out.
        reported = RunResult(
            framework_name="solving_fw",
            timesteps=("t1", "t2"),
            result_parameters={
                GAS: (
                    Parameter(attribute="p", values=(5.0, 6.0)),
                    Parameter(attribute="p_max_pu", values=(0.9, 0.9)),
                )
            },
        )

        solved = apply_results(solved_input, reported, Outcome.success())

        parameters = solved.get(GAS).parameters  # type: ignore[union-attr]
        assert {p.attribute: p.values for p in parameters}["p_max_pu"] == (0.1, 0.2)


class TestStatusOf:
    @pytest.mark.parametrize(
        "reason", [reason for reason in FailureReason if reason is not FailureReason.INFEASIBLE]
    )
    def test_every_other_failure_is_failed(self, reason: FailureReason) -> None:
        # INVALID is deliberately unreachable from here: a model the framework refuses is
        # refused by validate_values before a run exists, so no outcome carries it.
        # UNKNOWN is the one reason that insists on a detail.
        outcome = Outcome.failure(reason, detail="why" if reason is FailureReason.UNKNOWN else None)
        assert status_of(outcome) is NetworkStatus.FAILED
