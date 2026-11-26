from __future__ import annotations

import json
import threading
from dataclasses import dataclass, field
from typing import Any

import pytest
import tz_ps_models.framework as framework_registry
from pytest_bdd import given, parsers, then, when
from tz_ps_models import OBJECTIVE, Framework, NetworkKey, NetworkModel, NetworkStatus, Outcome
from tz_ps_ports import NetworkHandover, SolverDependencies, SolveRequest
from tz_ps_runner import Runner, SolverRegistry
from tz_ps_testing.in_memory_object_store import InMemoryObjectStore
from tz_ps_testing.solved_handover import write_solved_handover

from tests.conftest import StubFramework
from tests.steps.api_client import PROJECT
from tests.steps.attachments import AttachmentsContext
from tests.support.waits import TIMEOUT_SECONDS
from tz_ps_composer import dependencies
from tz_ps_composer.dependencies import get_runner, get_warehouse
from tz_ps_composer.network import Network
from tz_ps_composer.project import Project

STUB_FRAMEWORK = "stub"
NETWORK = "baseline"
HOURLY = ("2030-01-01T00:00:00", "2030-01-01T01:00:00", "2030-01-01T02:00:00")
_PROBLEM = "needs a widget"


class PreflightStubFramework(StubFramework):
    def __init__(self, name: str, problems: list[str]) -> None:
        super().__init__(name)
        self._problems = problems

    def list_solve_problems(self, model: NetworkModel) -> list[str]:
        return list(self._problems)


class RecordingSolver:
    """Keeps every input handover document it is given, and solves at once."""

    framework = STUB_FRAMEWORK

    def __init__(self) -> None:
        self.documents: list[dict[str, Any]] = []
        self.called = threading.Event()

    def is_provisioned(self) -> bool:
        return True

    def solve(self, request: SolveRequest) -> NetworkHandover:
        with request.input_handover.open_topology_for_read() as stream:
            self.documents.append(json.loads(stream.read().decode("utf-8")))
        self.called.set()
        return write_solved_handover(request.output_handover, metadata={OBJECTIVE: 1.0})


@dataclass
class StubRunContext:
    solvers: SolverRegistry = field(
        default_factory=lambda: SolverRegistry(SolverDependencies(InMemoryObjectStore()))
    )
    solver: RecordingSolver = field(default_factory=RecordingSolver)
    network: Network | None = None
    run_id: str | None = None
    versions_before: int = 0
    status_before: NetworkStatus | None = None
    framework: Framework | None = None
    registration_error: Exception | None = None
    problems: list[str] | None = None
    runner: Runner | None = None
    """The runner a run was submitted to, when it is not the ambient one."""


@pytest.fixture
def stub_run_context() -> StubRunContext:
    return StubRunContext()


def start_composer_with(solvers: SolverRegistry, monkeypatch: pytest.MonkeyPatch) -> None:
    """The ambient runner then solves on ``solvers``, as if they were discovered."""
    monkeypatch.setattr(dependencies, "build_solvers", lambda storage, object_store: solvers)
    dependencies.clear_dependencies()


def register(framework: Framework, monkeypatch: pytest.MonkeyPatch) -> Framework:
    monkeypatch.setitem(framework_registry._frameworks, framework.normalised_name, framework)
    return framework


def build_stub_network(
    context: StubRunContext, timesteps: tuple[str, ...] = HOURLY, *, with_series: bool = True
) -> Network:
    if not Project.build_default_factory().has_project(PROJECT):
        Project.create(PROJECT)
    network = Network(name=NETWORK, framework=STUB_FRAMEWORK)
    network.project_name = PROJECT
    network.set_timesteps(timesteps)
    network.add_component("Bus", "b", v_nom=1.0)
    if with_series:
        network.add_component("Generator", "g", bus="b", p_max_pu=[0.1] * len(timesteps))
    else:
        network.add_component("Generator", "g", bus="b")
    context.network = network
    return network


def save_and_count(context: StubRunContext) -> None:
    network = get_network(context)
    network.save(title="before the run")
    context.versions_before = len(network.list_versions())
    context.status_before = read_current_status()


def get_network(context: StubRunContext) -> Network:
    assert context.network is not None
    return context.network


def load_network() -> Network:
    return Project.get(PROJECT).get_network(NETWORK)


def read_current_status() -> NetworkStatus:
    key = NetworkKey(project=PROJECT, name=NETWORK)
    return get_warehouse().networks.get_record(key).version.status


def submit_and_wait(context: StubRunContext) -> Runner:
    run = load_network().solve()
    context.run_id = run.run_id
    runner = get_runner()
    runner.build_attempt_completion(run.run_id).future.result(timeout=TIMEOUT_SECONDS)
    return runner


def get_runner_of(context: StubRunContext) -> Runner:
    return context.runner or get_runner()


def get_outcome(context: StubRunContext) -> Outcome:
    assert context.run_id is not None
    outcome = get_runner_of(context).find_outcome(context.run_id)
    assert outcome is not None, "the run has no outcome"
    return outcome


# -- Given -------------------------------------------------------------------


@given(parsers.parse('a network on a stub framework whose list_solve_problems reports "{problem}"'))
def _(stub_run_context: StubRunContext, monkeypatch: pytest.MonkeyPatch, problem: str) -> None:
    stub_run_context.solvers.add_solver(stub_run_context.solver)
    start_composer_with(stub_run_context.solvers, monkeypatch)
    register(PreflightStubFramework(STUB_FRAMEWORK, [problem]), monkeypatch)
    build_stub_network(stub_run_context)
    save_and_count(stub_run_context)


@given("a stub framework that does not override list_solve_problems")
def _(stub_run_context: StubRunContext) -> None:
    stub_run_context.framework = StubFramework("stub-without-checks")


# -- When --------------------------------------------------------------------


@when("the modeller submits a run")
def _(stub_run_context: StubRunContext) -> None:
    submit_and_wait(stub_run_context)


@when("the modeller sets one of its attributes and saves")
def _(stub_run_context: StubRunContext, attachments_context: AttachmentsContext) -> None:
    network = load_network()
    network.update_component("Bus", "b", set={"v_nom": 2.0})
    try:
        network.save(title="edit the bus")
    except Exception as error:
        attachments_context.error = error


@when("the framework is registered and asked for the solve problems of a network")
def _(stub_run_context: StubRunContext, monkeypatch: pytest.MonkeyPatch) -> None:
    framework = stub_run_context.framework
    assert framework is not None
    monkeypatch.setattr(framework_registry, "_frameworks", dict(framework_registry._frameworks))
    try:
        Framework.register(framework)
    except Exception as error:
        stub_run_context.registration_error = error
        return
    model = NetworkModel(name=NETWORK, framework_name=framework.name)
    stub_run_context.problems = framework.list_solve_problems(model)


# -- Then --------------------------------------------------------------------


@then(parsers.parse('the run fails with failure reason "{reason}"'))
def _(stub_run_context: StubRunContext, reason: str) -> None:
    outcome = get_outcome(stub_run_context)
    assert not outcome.is_success, outcome
    assert outcome.failure_reason is not None
    assert outcome.failure_reason.value == reason, outcome


@then(parsers.parse('the failure detail names "{text}"'))
def _(stub_run_context: StubRunContext, text: str) -> None:
    detail = get_outcome(stub_run_context).detail
    assert detail is not None and text in detail, detail


@then("the stub solver is never called")
def _(stub_run_context: StubRunContext) -> None:
    assert not stub_run_context.solver.called.is_set()
    assert stub_run_context.solver.documents == []


@then("no new version of the network is written, and the network's status is unchanged")
def _(stub_run_context: StubRunContext) -> None:
    assert len(load_network().list_versions()) == stub_run_context.versions_before
    assert read_current_status() is stub_run_context.status_before


@then("registration succeeds")
def _(stub_run_context: StubRunContext) -> None:
    assert stub_run_context.registration_error is None, repr(stub_run_context.registration_error)
    assert stub_run_context.framework is not None
    assert Framework.get(stub_run_context.framework.name) is stub_run_context.framework


@then("it reports no problem")
def _(stub_run_context: StubRunContext) -> None:
    assert stub_run_context.problems == []
