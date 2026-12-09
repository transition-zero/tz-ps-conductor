"""A method whose preconditions a version does not meet is refused at submission, and
the runner checks again before it solves."""

from __future__ import annotations

from typing import Any

import pytest
import tz_ps_models.framework as framework_registry
from tz_ps_datawarehouse import RunRequest, SolveResult
from tz_ps_models import (
    HAS_RESULTS,
    OBJECTIVE,
    ComponentModel,
    ComponentType,
    FailureReason,
    Framework,
    MethodNotApplicableError,
    MethodPrecondition,
    NetworkKey,
    NetworkModel,
    NetworkRef,
    NetworkStatus,
    NewVersionTarget,
    Outcome,
    RunAttempt,
    RunMethod,
    StoredVersionInput,
)
from tz_ps_ports import NetworkHandover, SolverDependencies, SolveRequest
from tz_ps_runner import Runner, SolverRegistry
from tz_ps_testing.fixtures import BuildDurableRunner
from tz_ps_testing.in_memory_object_store import InMemoryObjectStore
from tz_ps_testing.solved_handover import write_solved_handover

from tests.support.waits import TIMEOUT_SECONDS
from tz_ps_conductor.dependencies import get_warehouse
from tz_ps_conductor.network import Network
from tz_ps_conductor.project import Project

_FRAMEWORK = "precondition-fw"

_SEALED = MethodPrecondition(name="sealed", unmet_detail="Seal this version first.")

_REWORDED = MethodPrecondition(name="has_results", unmet_detail="Solve it first.")

_METHODS = (
    RunMethod(name="solve", label="Solve", description="Solves the network."),
    RunMethod(
        name="refine",
        label="Refine",
        description="Starts from the results.",
        preconditions=(HAS_RESULTS,),
    ),
    RunMethod(
        name="polish",
        label="Polish",
        description="Starts from the results, and says so its own way.",
        preconditions=(_REWORDED,),
    ),
    RunMethod(
        name="operate",
        label="Operate",
        description="Runs a sealed version.",
        preconditions=(_SEALED,),
    ),
)


class _UncheckingFramework(Framework):
    @property
    def name(self) -> str:
        return _FRAMEWORK

    @property
    def component_types(self) -> tuple[ComponentType, ...]:
        return ()

    @property
    def methods(self) -> tuple[RunMethod, ...]:
        return _METHODS

    def build_component(self, data: dict[str, Any]) -> ComponentModel:
        raise NotImplementedError("a stub framework builds no component")

    def import_network(self, network: Any, *, name: str | None = None) -> NetworkModel:
        raise NotImplementedError("a stub framework imports nothing")


class _CheckingFramework(_UncheckingFramework):
    def __init__(self, is_sealed: bool) -> None:
        self.is_sealed = is_sealed
        self.checked: list[tuple[MethodPrecondition, str]] = []

    def is_precondition_met(self, precondition: MethodPrecondition, model: NetworkModel) -> bool:
        self.checked.append((precondition, model.name))
        return self.is_sealed


class _MethodRecordingSolver:
    framework = _FRAMEWORK

    def __init__(self) -> None:
        self.methods: list[str] = []

    def is_provisioned(self) -> bool:
        return True

    def solve(self, request: SolveRequest) -> NetworkHandover:
        self.methods.append(request.method)
        return write_solved_handover(request.output_handover, metadata={OBJECTIVE: 1.0})


def _register(monkeypatch: pytest.MonkeyPatch, framework: Framework) -> None:
    monkeypatch.setitem(framework_registry._frameworks, framework.normalised_name, framework)


def _build_runner(build: BuildDurableRunner, solver: _MethodRecordingSolver) -> Runner:
    solvers = SolverRegistry(SolverDependencies(InMemoryObjectStore()))
    solvers.add_solver(solver)
    return build(solvers)


def _settle(runner: Runner, run_id: str) -> None:
    runner.build_attempt_completion(run_id).future.result(timeout=TIMEOUT_SECONDS)


def _save_unsolved() -> Network:
    project = Project.create("acme")
    project.save_network(Network(name="baseline", framework=_FRAMEWORK), title="v1")
    return project.get_network("baseline")


def _save_solved() -> Network:
    unsolved = _save_unsolved()
    assert unsolved.version is not None
    get_warehouse().networks.update(
        NetworkKey(project="acme", name="baseline"),
        SolveResult(RunAttempt(run_id="run-1", attempt_id="job-1")),
        "results of run-1",
        status=NetworkStatus.SUCCEEDED,
        parent_version_id=unsolved.version,
    )
    return Project.get("acme").get_network("baseline")


@pytest.fixture
def unchecking(monkeypatch: pytest.MonkeyPatch) -> _UncheckingFramework:
    framework = _UncheckingFramework()
    _register(monkeypatch, framework)
    return framework


def test_a_method_needing_results_is_refused_on_a_version_holding_none_before_a_run_is_recorded(
    unchecking: _UncheckingFramework, build_durable_runner: BuildDurableRunner
) -> None:
    # Arrange
    runner = _build_runner(build_durable_runner, _MethodRecordingSolver())
    network = _save_unsolved()

    # Act
    with pytest.raises(MethodNotApplicableError) as refused:
        network.solve(method="refine", runner=runner)

    # Assert
    assert (refused.value.method, refused.value.reason) == (
        "refine",
        HAS_RESULTS,
    )
    assert runner.list_runs() == []


def test_a_method_rewording_has_results_is_refused_in_its_own_words(
    unchecking: _UncheckingFramework, build_durable_runner: BuildDurableRunner
) -> None:
    # Arrange
    runner = _build_runner(build_durable_runner, _MethodRecordingSolver())
    network = _save_unsolved()

    # Act
    with pytest.raises(MethodNotApplicableError) as refused:
        network.solve(method="polish", runner=runner)

    # Assert
    assert refused.value.reason == _REWORDED


@pytest.mark.parametrize("method", ["refine", "polish"])
def test_a_method_needing_results_runs_on_a_version_holding_them(
    unchecking: _UncheckingFramework, build_durable_runner: BuildDurableRunner, method: str
) -> None:
    # Arrange
    solver = _MethodRecordingSolver()
    runner = _build_runner(build_durable_runner, solver)
    network = _save_solved()

    # Act
    job = network.solve(method=method, runner=runner)
    _settle(runner, job.run_id)

    # Assert
    assert runner.get_latest_job(job.run_id).outcome == Outcome.build_success()
    assert solver.methods == [method]


def test_a_held_network_with_unsaved_edits_has_no_results_to_start_from(
    unchecking: _UncheckingFramework, build_durable_runner: BuildDurableRunner
) -> None:
    # Arrange
    runner = _build_runner(build_durable_runner, _MethodRecordingSolver())
    network = _save_solved()
    network.description = "edited since its solve"

    # Act
    with pytest.raises(MethodNotApplicableError) as refused:
        network.solve(method="refine", runner=runner)

    # Assert
    assert refused.value.reason == HAS_RESULTS


def test_a_kind_the_components_answer_is_asked_of_the_framework(
    monkeypatch: pytest.MonkeyPatch, build_durable_runner: BuildDurableRunner
) -> None:
    # Arrange
    framework = _CheckingFramework(is_sealed=False)
    _register(monkeypatch, framework)
    runner = _build_runner(build_durable_runner, _MethodRecordingSolver())
    network = _save_unsolved()

    # Act
    with pytest.raises(MethodNotApplicableError) as refused:
        network.solve(method="operate", runner=runner)

    # Assert
    assert refused.value.reason == _SEALED
    assert framework.checked == [(_SEALED, "baseline")]


def test_a_kind_the_framework_does_not_check_is_not_met(
    unchecking: _UncheckingFramework, build_durable_runner: BuildDurableRunner
) -> None:
    # Arrange
    runner = _build_runner(build_durable_runner, _MethodRecordingSolver())
    network = _save_solved()

    # Act
    with pytest.raises(MethodNotApplicableError) as refused:
        network.solve(method="operate", runner=runner)

    # Assert
    assert refused.value.reason == _SEALED


def test_each_method_s_availability_on_the_held_version_is_listed(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    # Arrange
    _register(monkeypatch, _CheckingFramework(is_sealed=True))
    network = _save_unsolved()

    # Act
    listed = network.list_method_availability()

    # Assert
    assert [(held.method, held.is_available, held.reason) for held in listed] == [
        ("solve", True, None),
        ("refine", False, HAS_RESULTS),
        ("polish", False, _REWORDED),
        ("operate", True, None),
    ]
    assert all(held.detail for held in listed)


@pytest.mark.parametrize(
    ("method", "detail"),
    [("refine", HAS_RESULTS.unmet_detail), ("polish", _REWORDED.unmet_detail)],
)
def test_the_runner_fails_a_run_whose_version_no_longer_meets_its_method_as_invalid(
    unchecking: _UncheckingFramework,
    build_durable_runner: BuildDurableRunner,
    method: str,
    detail: str,
) -> None:
    # Arrange
    solver = _MethodRecordingSolver()
    runner = _build_runner(build_durable_runner, solver)
    network = _save_unsolved()
    request = RunRequest(
        input=StoredVersionInput(
            network=NetworkRef(project="acme", name="baseline", version_id=network.version)
        ),
        target=NewVersionTarget(),
        method=method,
    )

    # Act
    run_id = runner.solve(request)
    _settle(runner, run_id)

    # Assert
    outcome = runner.get_latest_job(run_id).outcome
    assert outcome is not None
    assert outcome.failure_reason is FailureReason.INVALID
    assert outcome.detail == detail
    assert solver.methods == []


def test_the_runner_solves_a_run_whose_version_still_meets_its_method(
    unchecking: _UncheckingFramework, build_durable_runner: BuildDurableRunner
) -> None:
    # Arrange
    solver = _MethodRecordingSolver()
    runner = _build_runner(build_durable_runner, solver)
    network = _save_solved()
    request = RunRequest(
        input=StoredVersionInput(
            network=NetworkRef(project="acme", name="baseline", version_id=network.version)
        ),
        target=NewVersionTarget(),
        method="refine",
    )

    # Act
    run_id = runner.solve(request)
    _settle(runner, run_id)

    # Assert
    assert solver.methods == ["refine"]
