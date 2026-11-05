"""Steps for solving a Sienna network through the composition root's runner, so each solve
runs in a solve process that starts the Sienna solver runtime.

A scenario that names how the runtime behaves gets the stand-in in
``tests/support/sienna_stand_in.py``, installed as a ``julia`` on PATH.
"""

from __future__ import annotations

import json
import os
import re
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
from tz_ps_models import FailureReason, InvalidSolveParamsError, JobStatus, ObjectKey, Outcome
from tz_ps_ports import NetworkHandover, SolveError, SolveLimits, SolverDependencies, SolveRequest
from tz_ps_solver_sienna import SiennaSolver
from tz_ps_solver_sienna.container import MOUNT
from tz_ps_solver_sienna.pins import read_pins
from tz_ps_testing.in_memory_object_store import InMemoryObjectStore
from tz_ps_testing.input_handover import write_input_handover

from tests.steps.api_client import build_client, build_config, get
from tests.steps.api_lifecycle import LifecycleContext
from tests.steps.sienna_networks import FRAMEWORK, NETWORK, PROJECT, add_thermal_generator
from tests.support import sienna_stand_in as stand_in
from tests.support.sienna_files import C_SYS5, read_c_sys5
from tests.support.waits import SOLVER_RUNTIME_TIMEOUT_SECONDS, stops_growing, wait_until
from tz_ps_composer import Network, Project
from tz_ps_composer.compute_config import SOLVE_PROCESS_DIRECTORY, ComputeConfig
from tz_ps_composer.dependencies import (
    ENV_VAR,
    clear_dependencies,
    get_config,
    get_runner,
    stop_runner,
)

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
    resolution_tried: str = ""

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


def configure(
    context: SiennaSolveContext, monkeypatch: pytest.MonkeyPatch, storage: dict[str, str]
) -> None:
    """The storage root is named, so a scenario whose home is the real one keeps its own."""
    sections: dict[str, dict[str, Any]] = {
        "storage": {"root_path": str(context.state.parent / "composer")},
        "durable": {"log_poll_seconds": _LOG_POLL_SECONDS, "cancel_poll_seconds": _POLL_SECONDS},
        "compute": {"solve_grace_seconds": _GRACE_SECONDS, **context.compute},
    }
    monkeypatch.setenv(ENV_VAR, json.dumps(build_config(storage, sections)))
    clear_dependencies()


def _wait_while_running(context: SiennaSolveContext, condition: Callable[[], bool]) -> None:
    runner = get_runner()

    def holds_while_running() -> bool:
        if condition():
            return True
        outcome = runner.find_outcome(context.held_run)
        assert outcome is None, f"the run ended before the condition held: {outcome}"
        return False

    wait_until(holds_while_running, timeout_seconds=SOLVER_RUNTIME_TIMEOUT_SECONDS)


def read_outcome(context: SiennaSolveContext) -> Outcome:
    outcome = get_runner().find_outcome(context.held_run)
    assert outcome is not None, "the Sienna run has no outcome"
    return outcome


def wait_for_the_outcome(context: SiennaSolveContext) -> Outcome:
    runner = get_runner()
    runner.build_attempt_completion(context.held_run).future.result(
        timeout=SOLVER_RUNTIME_TIMEOUT_SECONDS
    )
    return read_outcome(context)


class _Growth:
    def __init__(self, path: Path) -> None:
        self._path = path
        self._size = path.stat().st_size
        self.changed_at = time.monotonic()

    def has_stopped(self) -> bool:
        size = self._path.stat().st_size
        now = time.monotonic()
        if size != self._size:
            self._size = size
            self.changed_at = now
        return now - self.changed_at >= _QUIET_SECONDS


def _wait_until_the_runtime_is_still(state: Path) -> float:
    """When the runtime and any child it started last beat, once all have stopped. A cancel
    returns once it is recorded, and the solve process ends the runtime at its next poll."""
    heartbeats = [state / stand_in.HEARTBEAT, state / stand_in.CHILD_HEARTBEAT]
    growths = [_Growth(path) for path in heartbeats if path.exists()]
    for growth in growths:
        wait_until(growth.has_stopped, "the runtime to stop")
    return max(growth.changed_at for growth in growths)


def _wait_until_still(path: Path) -> None:
    wait_until(lambda: stops_growing(path), f"{path.name} to stop growing")


def _build_handover(store: InMemoryObjectStore, name: str) -> NetworkHandover:
    return NetworkHandover(
        store,
        topology=ObjectKey(f"{name}/topology.json"),
        series=ObjectKey(f"{name}/series.parquet"),
    )


def _install_stand_in(
    context: SiennaSolveContext, monkeypatch: pytest.MonkeyPatch, directory: Path, behaviour: str
) -> None:
    stand_in.install(directory, context.state, behaviour)
    julia_directory = stand_in.build_julia_directory(directory)
    monkeypatch.setenv("PATH", os.pathsep.join([str(julia_directory), os.environ.get("PATH", "")]))
    monkeypatch.setenv("JULIA_DEPOT_PATH", str(stand_in.build_depot(directory)))
    monkeypatch.setenv(stand_in.STATE_VARIABLE, str(context.state))


# -- Given -------------------------------------------------------------------


@given(parsers.parse("a Sienna solver runtime that {behaviour}"))
def _(
    sienna_solve_context: SiennaSolveContext, monkeypatch: pytest.MonkeyPatch, behaviour: str
) -> None:
    assert behaviour in stand_in.BEHAVIOURS, behaviour
    if sys.platform == "win32":
        pytest.skip("the stand-in runtime is a shell script")
    _install_stand_in(sienna_solve_context, monkeypatch, Path.home() / "sienna", behaviour)


@given(
    "no Composer-provisioned Sienna runtime, and a julia on PATH with the runtime project "
    "instantiated"
)
def _(
    sienna_solve_context: SiennaSolveContext, monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    """The stand-in installed under another directory, which the solver reaches only through
    PATH and JULIA_DEPOT_PATH."""
    if sys.platform == "win32":
        pytest.skip("the stand-in runtime is a shell script")
    _install_stand_in(sienna_solve_context, monkeypatch, tmp_path / "elsewhere", "solves it")


@given(parsers.parse("a Sienna solver runtime image that {behaviour}"))
def _(
    sienna_solve_context: SiennaSolveContext, monkeypatch: pytest.MonkeyPatch, behaviour: str
) -> None:
    """No julia on PATH, so the solver runs the image through the container CLI."""
    assert behaviour in stand_in.BEHAVIOURS, behaviour
    if sys.platform == "win32":
        pytest.skip("the stand-in container CLI is a shell script")
    directory = Path.home() / "sienna-image"
    stand_in.install_container_cli(
        directory, sienna_solve_context.state, behaviour, read_pins().reference
    )
    cli_directory = stand_in.build_container_cli_directory(directory)
    monkeypatch.setenv("PATH", os.pathsep.join([str(cli_directory), os.environ.get("PATH", "")]))
    monkeypatch.delenv("JULIA_DEPOT_PATH", raising=False)
    monkeypatch.setenv(stand_in.STATE_VARIABLE, str(sienna_solve_context.state))


@given("a Sienna runtime container left running by an earlier Composer")
def _(sienna_solve_context: SiennaSolveContext) -> None:
    (sienna_solve_context.state / stand_in.LEFT_CONTAINERS).write_text("left-1\n", encoding="utf-8")


@given("no Sienna solver runtime provisioned")
def _(monkeypatch: pytest.MonkeyPatch, tmp_path: Path) -> None:
    monkeypatch.setenv("PATH", str(tmp_path / "no-julia-here"))
    monkeypatch.delenv("JULIA_DEPOT_PATH", raising=False)


@given(
    parsers.parse(
        "Composer whose solves may use {solve_limit:d} bytes and whose solve queries may use "
        "{query_limit:d} bytes"
    )
)
def _(sienna_solve_context: SiennaSolveContext, solve_limit: int, query_limit: int) -> None:
    sienna_solve_context.compute["solve_memory_limit_bytes"] = solve_limit
    sienna_solve_context.compute["memory_limit_bytes"] = query_limit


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
    configure(sienna_solve_context, monkeypatch, default_storage)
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


def _build_in_composer(
    context: SiennaSolveContext,
    monkeypatch: pytest.MonkeyPatch,
    storage: dict[str, str],
    timesteps: tuple[str, ...],
    resolution: str | None,
) -> None:
    configure(context, monkeypatch, storage)
    Project.create(PROJECT)
    network = Network(NETWORK, FRAMEWORK)
    network.project_name = PROJECT
    network.set_time_axis(timesteps, resolution=resolution)
    add_thermal_generator(network, "unit")
    # Preflight refuses a network with no series, whatever its axis.
    demand = {"series[name=max_active_power]": [0.5] * len(timesteps)}
    network.add_component("PowerLoad", "load", bus="north", **demand)
    network.save(title="built")
    context.network = network


_BUILT_AXES = {
    "whose time axis has snapshots at 00:00, 01:00 and 03:00": (
        ("2030-01-01T00:00:00", "2030-01-01T01:00:00", "2030-01-01T03:00:00"),
        None,
    ),
    "with one snapshot and no resolution": (("2030-01-01T00:00:00",), None),
    "with hourly snapshots and the resolution set to PT30M": (
        ("2030-01-01T00:00:00", "2030-01-01T01:00:00", "2030-01-01T02:00:00"),
        "PT30M",
    ),
    'with timesteps "low", "mid" and "high" and no resolution': (("low", "mid", "high"), None),
    "with hourly snapshots": (("2030-01-01T00:00:00", "2030-01-01T01:00:00"), "PT1H"),
}


@given(
    parsers.re(
        f"a Sienna network built in Composer to solve "
        f"(?P<axis>{'|'.join(map(re.escape, _BUILT_AXES))})$"
    )
)
def _(
    sienna_solve_context: SiennaSolveContext,
    monkeypatch: pytest.MonkeyPatch,
    default_storage: dict[str, str],
    axis: str,
) -> None:
    timesteps, resolution = _BUILT_AXES[axis]
    _build_in_composer(sienna_solve_context, monkeypatch, default_storage, timesteps, resolution)


@given(
    parsers.re(
        r"c_sys5 (?P<carried>carrying a ThermalMultiStart and an OnlineReserve|as a static "
        r"document, with no series,) imported and saved as a Sienna network$"
    )
)
def _(
    sienna_solve_context: SiennaSolveContext,
    monkeypatch: pytest.MonkeyPatch,
    default_storage: dict[str, str],
    tmp_path: Path,
    carried: str,
) -> None:
    configure(sienna_solve_context, monkeypatch, default_storage)
    system = read_c_sys5()
    if carried.startswith("carrying"):
        system.list_records("ThermalMultiStart").append(
            {"id": system.build_with_new_id(), "name": "multi-1", "available": True, "bus": 1}
        )
        system.list_records("OnlineReserve").append(
            {"id": system.build_with_new_id(), "name": "spin-1"}
        )
    else:
        system.document["time_series_associations"] = []
        system.document["time_series_storage_file"] = None
        system.arrays.clear()
    Project.create(PROJECT)
    network = Network.load_network_file(
        FRAMEWORK, system.write(tmp_path / "document"), name=NETWORK
    )
    network.project_name = PROJECT
    network.save(title="import")
    sienna_solve_context.network = network


# -- When --------------------------------------------------------------------


@when("the modeller sets the time axis's resolution to one hour and submits a Sienna run")
def _(sienna_solve_context: SiennaSolveContext) -> None:
    network = sienna_solve_context.held
    network.set_time_axis(network.timesteps, resolution="PT1H")
    sienna_solve_context.run_id = network.solve().run_id
    wait_for_the_outcome(sienna_solve_context)


@when(parsers.parse('the modeller sets the Sienna time axis\'s resolution to "{value}"'))
def _(sienna_solve_context: SiennaSolveContext, value: str) -> None:
    network = sienna_solve_context.held
    sienna_solve_context.resolution_tried = value
    try:
        network.set_time_axis(network.timesteps, resolution=value)
    except ValueError as error:
        sienna_solve_context.refusal = error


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
    wait_for_the_outcome(sienna_solve_context)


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
    sienna_solve_context.ended_at = _wait_until_the_runtime_is_still(sienna_solve_context.state)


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
    outcome = read_outcome(sienna_solve_context)
    assert outcome.failure_reason is FailureReason(reason), outcome


@then("the Sienna run succeeds")
def _(sienna_solve_context: SiennaSolveContext) -> None:
    outcome = read_outcome(sienna_solve_context)
    assert outcome.is_success, outcome


@then(parsers.parse('the Sienna failure detail names "{text}"'))
def _(sienna_solve_context: SiennaSolveContext, text: str) -> None:
    outcome = read_outcome(sienna_solve_context)
    assert text in (outcome.detail or ""), outcome


@then("the failure detail holds the runtime's exit status and the last lines of its log")
def _(sienna_solve_context: SiennaSolveContext) -> None:
    detail = read_outcome(sienna_solve_context).detail or ""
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
    wait_for_the_outcome(sienna_solve_context)


@then(parsers.parse('the Sienna solve fails as "{reason}", naming the spill directory'))
def _(sienna_solve_context: SiennaSolveContext, reason: str) -> None:
    error = sienna_solve_context.error
    dependencies = sienna_solve_context.dependencies
    assert error is not None, "the solve did not fail"
    assert dependencies is not None and dependencies.limits is not None
    assert error.reason is FailureReason(reason), error
    assert str(dependencies.limits.spill_directory) in (error.detail or ""), error.detail


@then("the Sienna network still saves and writes")
def _(sienna_solve_context: SiennaSolveContext, tmp_path: Path) -> None:
    network = Project.get(PROJECT).get_network(NETWORK)
    network.description = "saved again"
    network.save(title="after the refusal")
    written = tmp_path / "written" / "system.json"
    written.parent.mkdir()
    network.write_network_file(written)
    assert written.is_file()


@then("the setter refuses it, naming the value")
def _(sienna_solve_context: SiennaSolveContext) -> None:
    refusal = sienna_solve_context.refusal
    assert refusal is not None, "the setter accepted the resolution"
    assert sienna_solve_context.resolution_tried in str(refusal), refusal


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
    assert wait_for_the_outcome(sienna_solve_context).is_success


@then('the Sienna run\'s status is "cancelled"')
def _(sienna_solve_context: SiennaSolveContext) -> None:
    assert get_runner().get_status(sienna_solve_context.held_run) is JobStatus.CANCELLED


@then("the runtime process is no longer running within the grace period")
def _(sienna_solve_context: SiennaSolveContext) -> None:
    waited = sienna_solve_context.ended_at - sienna_solve_context.cancelled_at
    assert waited < _GRACE_SECONDS, waited
    _wait_until_still(sienna_solve_context.state / stand_in.HEARTBEAT)


@then("the runtime process and its child are no longer running within the grace period")
def _(sienna_solve_context: SiennaSolveContext) -> None:
    waited = sienna_solve_context.ended_at - sienna_solve_context.cancelled_at
    assert waited < _GRACE_SECONDS, waited
    _wait_until_still(sienna_solve_context.state / stand_in.HEARTBEAT)
    _wait_until_still(sienna_solve_context.state / stand_in.CHILD_HEARTBEAT)


@then("the runtime process is no longer running once the grace period has passed")
def _(sienna_solve_context: SiennaSolveContext) -> None:
    waited = sienna_solve_context.ended_at - sienna_solve_context.cancelled_at
    # The runtime outlives SIGTERM, so the cancel waits out the grace before it kills.
    assert waited >= _GRACE_SECONDS * 0.9, waited
    _wait_until_still(sienna_solve_context.state / stand_in.HEARTBEAT)


@then(parsers.re(r"the runtime process is no longer running(?P<_when> when the stop returns)?$"))
def _(sienna_solve_context: SiennaSolveContext) -> None:
    _wait_until_still(sienna_solve_context.state / stand_in.HEARTBEAT)


@then("the run's scratch files are discarded")
def _(sienna_solve_context: SiennaSolveContext) -> None:
    run_directory = Path(stand_in.read_launch(sienna_solve_context.state)["run_directory"])
    wait_until(lambda: not run_directory.exists(), "the run directory to go")


@then("the Sienna run has no recorded outcome")
def _(sienna_solve_context: SiennaSolveContext) -> None:
    # Long enough for a step the stop left running to record, had it been able to.
    time.sleep(1.0)
    job = build_run_store(get_config(StorageConfig)).get_latest_job(sienna_solve_context.held_run)
    assert job.outcome is None, job.outcome


def _find_container_call(context: SiennaSolveContext, command: str) -> list[str]:
    calls = [call for call in stand_in.read_container_calls(context.state) if call[0] == command]
    assert calls, f"the container CLI was never asked to {command}"
    return calls[-1]


@then(
    parsers.parse(
        "the runtime container was started on the mounted run directory with a memory limit "
        "of {limit:d} bytes"
    )
)
def _(sienna_solve_context: SiennaSolveContext, limit: int) -> None:
    run = _find_container_call(sienna_solve_context, "run")
    assert f"--memory={limit}" in run, run
    assert any(entry.endswith(f":{MOUNT}") for entry in run if entry.startswith("--volume=")), run
    assert run[-1] == str(MOUNT), run


@then("the runtime container was removed")
def _(sienna_solve_context: SiennaSolveContext) -> None:
    run = _find_container_call(sienna_solve_context, "run")
    (name,) = (entry.removeprefix("--name=") for entry in run if entry.startswith("--name="))
    calls = stand_in.read_container_calls(sienna_solve_context.state)
    assert ["rm", "--force", name] in calls, calls


@then("the containers left for this storage root were stopped and removed")
def _(sienna_solve_context: SiennaSolveContext) -> None:
    root = get_config(StorageConfig).resolved_root_path
    ps = _find_container_call(sienna_solve_context, "ps")
    assert f"--filter=label=tz-ps-composer.storage-root={root}" in ps, ps
    assert not any("solve-id" in entry for entry in ps), ps
    calls = stand_in.read_container_calls(sienna_solve_context.state)
    grace = round(get_config(ComputeConfig).solve_grace_seconds)
    assert ["stop", f"--time={grace}", "left-1"] in calls, calls
    assert ["rm", "--force", "left-1"] in calls, calls


@then("that solve directory no longer exists")
def _(sienna_solve_context: SiennaSolveContext) -> None:
    assert sienna_solve_context.left is not None
    assert not sienna_solve_context.left.exists()


@then(parsers.parse("the Sienna failure detail says {text}"))
def _(sienna_solve_context: SiennaSolveContext, text: str) -> None:
    outcome = read_outcome(sienna_solve_context)
    assert text in (outcome.detail or ""), outcome
