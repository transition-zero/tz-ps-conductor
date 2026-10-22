"""Steps for solving a Sienna network through the composition root's runner, so each solve
runs in a solve process that starts the Sienna solver runtime.

A scenario that names how the runtime behaves gets the stand-in in
``tests/support/sienna_stand_in.py``, installed where provisioning puts Julia.
"""

from __future__ import annotations

import json
import os
import stat
import sys
import time
from collections.abc import Callable
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any

import pytest
from pytest_bdd import given, parsers, then, when
from tz_ps_datawarehouse import StorageConfig, build_run_store
from tz_ps_models import FailureReason, InvalidSolveParamsError, ObjectKey, Outcome
from tz_ps_ports import NetworkHandover, SolveError, SolveLimits, SolverDependencies, SolveRequest
from tz_ps_solver_sienna import SiennaSolver
from tz_ps_testing.in_memory_object_store import InMemoryObjectStore
from tz_ps_testing.input_handover import write_input_handover

from tests.steps.api_client import build_client, build_config, get
from tests.steps.api_lifecycle import LifecycleContext
from tests.steps.sienna_networks import FRAMEWORK, NETWORK, PROJECT
from tests.support import sienna_stand_in as stand_in
from tests.support.sienna_files import C_SYS5
from tz_ps_composer import Network, Project
from tz_ps_composer.compute_config import SOLVE_PROCESS_DIRECTORY
from tz_ps_composer.dependencies import (
    ENV_VAR,
    clear_dependencies,
    get_config,
    get_runner,
    stop_runner,
)

TIMEOUT_SECONDS = 300.0
_POLL_SECONDS = 0.05
_LOG_POLL_SECONDS = 0.1
_GRACE_SECONDS = 2.0
_QUIET_SECONDS = 0.5
_LOG_LIMIT = 1000


@dataclass
class SiennaSolveContext:
    state: Path
    network: Network | None = None
    refusal: Exception | None = None
    params: dict[str, Any] = field(default_factory=dict)
    compute: dict[str, Any] = field(default_factory=dict)
    run_id: str | None = None
    dependencies: SolverDependencies | None = None
    error: SolveError | None = None
    left: Path | None = None
    cancelled_at: float = 0.0
    ended_at: float = 0.0

    @property
    def held(self) -> Network:
        assert self.network is not None, "no Sienna network has been saved"
        return self.network

    @property
    def held_run(self) -> str:
        assert self.run_id is not None, "no Sienna run has been submitted"
        return self.run_id


@pytest.fixture
def sienna_solve_context(tmp_path: Path) -> SiennaSolveContext:
    return SiennaSolveContext(state=tmp_path / "stand-in")


def _configure(
    context: SiennaSolveContext, monkeypatch: pytest.MonkeyPatch, storage: dict[str, str]
) -> None:
    sections: dict[str, dict[str, Any]] = {
        "durable": {"log_poll_seconds": _LOG_POLL_SECONDS},
        "compute": {"solve_grace_seconds": _GRACE_SECONDS, **context.compute},
    }
    monkeypatch.setenv(ENV_VAR, json.dumps(build_config(storage, sections)))
    clear_dependencies()


def _wait_while_running(context: SiennaSolveContext, condition: Callable[[], bool]) -> None:
    deadline = time.monotonic() + TIMEOUT_SECONDS
    runner = get_runner()
    while not condition():
        outcome = runner.find_outcome(context.held_run)
        assert outcome is None, f"the run ended before the condition held: {outcome}"
        assert time.monotonic() < deadline, "the condition never held"
        time.sleep(_POLL_SECONDS)


def _read_outcome(context: SiennaSolveContext) -> Outcome:
    outcome = get_runner().find_outcome(context.held_run)
    assert outcome is not None, "the Sienna run has no outcome"
    return outcome


def _wait_for_the_outcome(context: SiennaSolveContext) -> Outcome:
    runner = get_runner()
    runner.build_attempt_completion(context.held_run).future.result(timeout=TIMEOUT_SECONDS)
    return _read_outcome(context)


def _is_still(path: Path) -> bool:
    before = path.stat().st_size
    time.sleep(_QUIET_SECONDS)
    return path.stat().st_size == before


def _build_handover(store: InMemoryObjectStore, name: str) -> NetworkHandover:
    return NetworkHandover(
        store,
        topology=ObjectKey(f"{name}/topology.json"),
        series=ObjectKey(f"{name}/series.parquet"),
    )


# -- Given -------------------------------------------------------------------


@given(parsers.parse("a Sienna solver runtime that {behaviour}"))
def _(
    sienna_solve_context: SiennaSolveContext, monkeypatch: pytest.MonkeyPatch, behaviour: str
) -> None:
    assert behaviour in stand_in.BEHAVIOURS, behaviour
    if sys.platform == "win32":
        pytest.skip("the stand-in runtime is a shell script")
    stand_in.install(Path.home(), sienna_solve_context.state, behaviour)
    monkeypatch.setenv(stand_in.STATE_VARIABLE, str(sienna_solve_context.state))


@given("no Sienna solver runtime provisioned")
def _(monkeypatch: pytest.MonkeyPatch, tmp_path: Path) -> None:
    monkeypatch.setenv("PATH", str(tmp_path / "no-julia-here"))
    monkeypatch.delenv("JULIA_DEPOT_PATH", raising=False)


@given(parsers.parse("Composer whose solve queries may use {limit:d} bytes"))
def _(sienna_solve_context: SiennaSolveContext, limit: int) -> None:
    sienna_solve_context.compute["memory_limit_bytes"] = limit


@given(
    parsers.re(
        r"Composer whose Sienna runtime may take (?P<seconds>\d+) seconds? "
        r'(?P<stretch>to reach "solving"|to write its results|to solve)$'
    )
)
def _(sienna_solve_context: SiennaSolveContext, seconds: str, stretch: str) -> None:
    allowance = {
        'to reach "solving"': "start_up_seconds",
        "to write its results": "writing_seconds",
        "to solve": "maximum_solve_seconds",
    }[stretch]
    held = sienna_solve_context.compute.setdefault("runtime_allowances", {})
    held[allowance] = float(seconds)


@given(
    "a solve directory holding a Sienna run directory, left by a Composer process killed with "
    "SIGKILL"
)
def _(sienna_solve_context: SiennaSolveContext) -> None:
    solve_directory = (
        get_config(StorageConfig).resolved_root_path / SOLVE_PROCESS_DIRECTORY / "left-by-a-crash"
    )
    run_directory = solve_directory / "sienna-runs" / "left"
    run_directory.mkdir(parents=True)
    (run_directory / "system.json").write_text("{}", encoding="utf-8")
    sienna_solve_context.left = solve_directory


@given("c_sys5 imported and saved as a Sienna network")
def _(
    sienna_solve_context: SiennaSolveContext,
    monkeypatch: pytest.MonkeyPatch,
    default_storage: dict[str, str],
) -> None:
    _configure(sienna_solve_context, monkeypatch, default_storage)
    Project.create(PROJECT)
    network = Network.load_network_file(FRAMEWORK, C_SYS5, name=NETWORK)
    network.project_name = PROJECT
    network.save(title="import")
    sienna_solve_context.network = network


@given("a Sienna solver constructed with no solve limits")
def _(sienna_solve_context: SiennaSolveContext) -> None:
    sienna_solve_context.dependencies = SolverDependencies(InMemoryObjectStore())


@given("a Sienna solver whose spill directory it cannot write to")
def _(sienna_solve_context: SiennaSolveContext, tmp_path: Path) -> None:
    spill = tmp_path / "read-only-spill"
    spill.mkdir()
    spill.chmod(stat.S_IRUSR | stat.S_IXUSR)
    limits = SolveLimits(memory_limit_bytes=1024**3, spill_directory=spill)
    sienna_solve_context.dependencies = SolverDependencies(InMemoryObjectStore(), limits)


# -- When --------------------------------------------------------------------


@when(parsers.parse("a run of the Sienna network is submitted with solve parameters {params}"))
def _(sienna_solve_context: SiennaSolveContext, params: str) -> None:
    chosen: dict[str, Any] = json.loads(params)
    try:
        sienna_solve_context.held.solve(params=chosen)
    except InvalidSolveParamsError as error:
        sienna_solve_context.refusal = error


@when("the modeller submits a Sienna run")
def _(sienna_solve_context: SiennaSolveContext) -> None:
    run = sienna_solve_context.held.solve(params=sienna_solve_context.params or None)
    sienna_solve_context.run_id = run.run_id


@when("the modeller submits a Sienna run and polls it to completion")
def _(sienna_solve_context: SiennaSolveContext) -> None:
    run = sienna_solve_context.held.solve(params=sienna_solve_context.params or None)
    sienna_solve_context.run_id = run.run_id
    _wait_for_the_outcome(sienna_solve_context)


@when("the runtime is solving inside the solve process's group")
def _(sienna_solve_context: SiennaSolveContext) -> None:
    """The solve process leads its own group, so the runtime's group is led by its parent,
    which is not this process's group."""
    state = sienna_solve_context.state
    _wait_while_running(sienna_solve_context, (state / stand_in.HEARTBEAT).exists)
    if "child" in (state / "behaviour").read_text(encoding="utf-8"):
        _wait_while_running(sienna_solve_context, (state / stand_in.CHILD_HEARTBEAT).exists)
    launch = stand_in.read_launch(state)
    assert launch["process_group"] == launch["parent"], launch
    assert launch["process_group"] != os.getpgid(0), launch


@when("the modeller cancels the Sienna run")
def _(sienna_solve_context: SiennaSolveContext) -> None:
    sienna_solve_context.cancelled_at = time.monotonic()
    get_runner().cancel(sienna_solve_context.held_run)
    _wait_for_the_outcome(sienna_solve_context)
    sienna_solve_context.ended_at = time.monotonic()


@when("Composer is asked to stop")
def _(sienna_solve_context: SiennaSolveContext) -> None:
    sienna_solve_context.cancelled_at = time.monotonic()
    stop_runner()
    sienna_solve_context.ended_at = time.monotonic()


@when("Composer starts")
def _() -> None:
    get_runner()


@when("the Sienna solver solves c_sys5 in this process")
def _(sienna_solve_context: SiennaSolveContext) -> None:
    dependencies = sienna_solve_context.dependencies
    assert dependencies is not None
    store = InMemoryObjectStore()
    request = SolveRequest(
        "run-1", {}, _build_handover(store, "input"), _build_handover(store, "output")
    )
    write_input_handover(
        request.input_handover, Network.load_network_file(FRAMEWORK, C_SYS5, name=NETWORK).model
    )
    try:
        SiennaSolver(dependencies).solve(request)
    except SolveError as error:
        sienna_solve_context.error = error


# -- Then --------------------------------------------------------------------


@then(parsers.parse('the Sienna submission is refused and names "{name}"'))
def _(sienna_solve_context: SiennaSolveContext, name: str) -> None:
    assert sienna_solve_context.refusal is not None, "the submission was not refused"
    assert name in str(sienna_solve_context.refusal), sienna_solve_context.refusal


@then(parsers.parse('the Sienna run fails with failure reason "{reason}"'))
def _(sienna_solve_context: SiennaSolveContext, reason: str) -> None:
    outcome = _read_outcome(sienna_solve_context)
    assert outcome.failure_reason is FailureReason(reason), outcome


@then("the Sienna run succeeds")
def _(sienna_solve_context: SiennaSolveContext) -> None:
    outcome = _read_outcome(sienna_solve_context)
    assert outcome.is_success, outcome


@then(parsers.parse('the Sienna failure detail names "{text}"'))
def _(sienna_solve_context: SiennaSolveContext, text: str) -> None:
    outcome = _read_outcome(sienna_solve_context)
    assert text in (outcome.detail or ""), outcome


@then("the failure detail holds the runtime's exit status and the last lines of its log")
def _(sienna_solve_context: SiennaSolveContext) -> None:
    detail = _read_outcome(sienna_solve_context).detail or ""
    assert "exit status 1" in detail, detail
    for line in stand_in.LAST_LINES:
        assert line in detail, detail


@then("the Sienna run has exactly one attempt")
def _(sienna_solve_context: SiennaSolveContext) -> None:
    runs = get_runner().runs
    assert len(runs.list_jobs(sienna_solve_context.held_run)) == 1
    log = runs.read_log(sienna_solve_context.held_run, limit=_LOG_LIMIT)
    assert log.attempt is not None and log.attempt.attempt == 1, log.attempt


@then(parsers.parse("the runtime was started with --heap-size-hint for {limit:d} bytes"))
def _(sienna_solve_context: SiennaSolveContext, limit: int) -> None:
    argv = stand_in.read_launch(sienna_solve_context.state)["argv"]
    assert f"--heap-size-hint={limit}" in argv, argv


@then("the runtime was started with no --heap-size-hint")
def _(sienna_solve_context: SiennaSolveContext) -> None:
    argv = stand_in.read_launch(sienna_solve_context.state)["argv"]
    assert not any(argument.startswith("--heap-size-hint") for argument in argv), argv


@then("the runtime's run directory was inside the solve's spill directory")
def _(sienna_solve_context: SiennaSolveContext) -> None:
    run_directory = Path(stand_in.read_launch(sienna_solve_context.state)["run_directory"])
    solves = get_config(StorageConfig).resolved_root_path / SOLVE_PROCESS_DIRECTORY
    assert run_directory.parent.name == "sienna-runs", run_directory
    assert run_directory.parent.parent.parent == solves, run_directory


@then("the runtime's run directory no longer exists")
def _(sienna_solve_context: SiennaSolveContext) -> None:
    run_directory = Path(stand_in.read_launch(sienna_solve_context.state)["run_directory"])
    assert not run_directory.exists(), run_directory


@then("the runtime's run directory has mode 0700 while the run is in progress")
def _(sienna_solve_context: SiennaSolveContext) -> None:
    _wait_while_running(sienna_solve_context, (sienna_solve_context.state / stand_in.LAUNCH).exists)
    launch = stand_in.read_launch(sienna_solve_context.state)
    assert launch["mode"] == 0o700, oct(launch["mode"])
    assert Path(launch["run_directory"]).is_dir()
    get_runner().cancel(sienna_solve_context.held_run)
    _wait_for_the_outcome(sienna_solve_context)


@then(parsers.parse('the Sienna solve fails as "{reason}", naming the spill directory'))
def _(sienna_solve_context: SiennaSolveContext, reason: str) -> None:
    error = sienna_solve_context.error
    dependencies = sienna_solve_context.dependencies
    assert error is not None, "the solve did not fail"
    assert dependencies is not None and dependencies.limits is not None
    assert error.reason is FailureReason(reason), error
    assert str(dependencies.limits.spill_directory) in (error.detail or ""), error.detail


@then("Composer's API answers the next request")
def _(lifecycle_context: LifecycleContext) -> None:
    response = get(build_client(lifecycle_context.stack), "/api/projects")
    assert response.status_code == 200, response.text


@then("no ~/tz-ps-composer/runtimes/sienna directory exists")
def _() -> None:
    assert not (Path.home() / "tz-ps-composer" / "runtimes" / "sienna").exists()


@then(
    "the Sienna run's log shows the runtime's start-up and HiGHS's iterations while the run "
    "is in progress"
)
def _(sienna_solve_context: SiennaSolveContext) -> None:
    runner = get_runner()

    def _shows_highs() -> bool:
        lines = runner.runs.read_log(sienna_solve_context.held_run, limit=_LOG_LIMIT).lines
        return any("Running HiGHS" in line.text for line in lines)

    _wait_while_running(sienna_solve_context, _shows_highs)
    lines = runner.runs.read_log(sienna_solve_context.held_run, limit=_LOG_LIMIT).lines
    assert any(line.text == "::phase started" for line in lines), lines
    assert runner.find_outcome(sienna_solve_context.held_run) is None
    (sienna_solve_context.state / stand_in.RELEASE).touch()
    assert _wait_for_the_outcome(sienna_solve_context).is_success


@then('the Sienna run\'s status is "cancelled"')
def _(sienna_solve_context: SiennaSolveContext) -> None:
    outcome = _read_outcome(sienna_solve_context)
    assert outcome.failure_reason is FailureReason.CANCELLED, outcome


@then("the runtime process is no longer running within the grace period")
def _(sienna_solve_context: SiennaSolveContext) -> None:
    waited = sienna_solve_context.ended_at - sienna_solve_context.cancelled_at
    assert waited < _GRACE_SECONDS, waited
    assert _is_still(sienna_solve_context.state / stand_in.HEARTBEAT)


@then("the runtime process and its child are no longer running within the grace period")
def _(sienna_solve_context: SiennaSolveContext) -> None:
    waited = sienna_solve_context.ended_at - sienna_solve_context.cancelled_at
    assert waited < _GRACE_SECONDS, waited
    assert _is_still(sienna_solve_context.state / stand_in.HEARTBEAT)
    assert _is_still(sienna_solve_context.state / stand_in.CHILD_HEARTBEAT)


@then("the runtime process is no longer running once the grace period has passed")
def _(sienna_solve_context: SiennaSolveContext) -> None:
    waited = sienna_solve_context.ended_at - sienna_solve_context.cancelled_at
    # The runtime outlives SIGTERM, so the cancel waits out the grace before it kills.
    assert waited >= _GRACE_SECONDS * 0.9, waited
    assert _is_still(sienna_solve_context.state / stand_in.HEARTBEAT)


@then(parsers.re(r"the runtime process is no longer running(?P<_when> when the stop returns)?$"))
def _(sienna_solve_context: SiennaSolveContext) -> None:
    assert _is_still(sienna_solve_context.state / stand_in.HEARTBEAT)


@then("the run's scratch files are discarded")
def _(sienna_solve_context: SiennaSolveContext) -> None:
    run_directory = Path(stand_in.read_launch(sienna_solve_context.state)["run_directory"])
    assert not run_directory.exists(), run_directory


@then("the Sienna run has no recorded outcome")
def _(sienna_solve_context: SiennaSolveContext) -> None:
    # Long enough for a step the stop left running to record, had it been able to.
    time.sleep(1.0)
    job = build_run_store(get_config(StorageConfig)).get_latest_job(sienna_solve_context.held_run)
    assert job.outcome is None, job.outcome


@then("that solve directory no longer exists")
def _(sienna_solve_context: SiennaSolveContext) -> None:
    assert sienna_solve_context.left is not None
    assert not sienna_solve_context.left.exists()


@then(parsers.parse("the Sienna failure detail says {text}"))
def _(sienna_solve_context: SiennaSolveContext, text: str) -> None:
    outcome = _read_outcome(sienna_solve_context)
    assert text in (outcome.detail or ""), outcome
