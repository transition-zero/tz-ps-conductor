"""The steps here share ``lifecycle_context`` with api_lifecycle.py and keep only the runs a
scenario wrote straight into an old database in ``run_details_context``."""

from __future__ import annotations

from dataclasses import dataclass, field
from datetime import datetime
from pathlib import Path
from typing import Any

import pytest
from pytest_bdd import given, parsers, then, when
from tz_ps_datawarehouse import DurableRunStore, RunRequest
from tz_ps_datawarehouse.adapters.outbound.sqlite.run_store import SqliteRunStore
from tz_ps_models import (
    OBJECTIVE,
    SOLVE_TIME,
    ComponentModel,
    FailureReason,
    HandoverInput,
    HandoverTarget,
    NetworkModel,
    NetworkRef,
    Outcome,
    Parameter,
    SeriesIdentity,
    VersionId,
)
from tz_ps_ports import NetworkHandover
from tz_ps_testing.input_handover import write_input_handover
from tz_ps_testing.runs_before_run_times import RunBeforeRunTimes, write_runs_before_run_times
from tz_ps_testing.solved_handover import write_solved_handover

from tests.steps.api_client import FRAMEWORK, SNAPSHOT, build_handover_keys, get
from tests.steps.api_lifecycle import (
    LifecycleContext,
    SolvedResult,
    _body,
    _client,
    _object_store,
    _refusing,
    _start_with_solver,
)

_RECORDED_AT = "2020-01-01T00:00:00+00:00"
_RECORDED_FINISHED_AT = "2020-01-01T00:05:00+00:00"
_RECORDED_ERROR = "no feasible dispatch"


@dataclass
class RunDetailsContext:
    by_label: dict[str, str] = field(default_factory=dict)


@pytest.fixture
def run_details_context() -> RunDetailsContext:
    return RunDetailsContext()


def _parse_objective(value: str) -> float | str:
    return value if value in ("Infinity", "-Infinity", "NaN") else float(value)


def _reporting_measurements(objective: float | str, seconds: float | int) -> SolvedResult:
    def _write(handover: NetworkHandover) -> NetworkHandover:
        return write_solved_handover(
            handover,
            metadata={OBJECTIVE: objective, SOLVE_TIME: seconds},
            timesteps=(SNAPSHOT,),
            series={SeriesIdentity("Generator", "gas", "p"): (30.0,)},
        )

    return _write


@given(
    parsers.parse(
        'a running API whose solver reports an objective of "{objective}" in {seconds:g} seconds'
    )
)
def _(
    lifecycle_context: LifecycleContext,
    run_store: DurableRunStore,
    objective: str,
    seconds: float,
) -> None:
    solved = _reporting_measurements(_parse_objective(objective), seconds)
    _start_with_solver(lifecycle_context, run_store, solved)


@given("a running API whose solver reports a solve time too large for a float")
def _(lifecycle_context: LifecycleContext, run_store: DurableRunStore) -> None:
    solved = _reporting_measurements(1500.0, 10**400)
    _start_with_solver(lifecycle_context, run_store, solved)


@given("a running API whose solver is not installed")
def _(lifecycle_context: LifecycleContext, run_store: DurableRunStore) -> None:
    solved = _reporting_measurements(1500.0, 1.0)
    _start_with_solver(lifecycle_context, run_store, solved, is_provisioned=False)


@given("a running API on a run store holding runs recorded before runs kept their times")
def _(
    lifecycle_context: LifecycleContext,
    run_details_context: RunDetailsContext,
    tmp_path: Path,
) -> None:
    database = tmp_path / "before-times.sqlite"
    write_runs_before_run_times(database, _build_runs_before_run_times())
    run_details_context.by_label = {"succeeded": "before-succeeded", "failed": "before-failed"}
    store = SqliteRunStore(f"sqlite:///{database}")
    _start_with_solver(lifecycle_context, store, _refusing(FailureReason.INFEASIBLE))


def _build_runs_before_run_times() -> list[RunBeforeRunTimes]:
    network = NetworkRef(project="acme", name="baseline", version_id=VersionId("v1"))
    return [
        RunBeforeRunTimes(
            run_id="before-succeeded",
            job_id="job-succeeded",
            status="succeeded",
            outcome=Outcome.build_success(),
            network=network,
            created_at=_RECORDED_AT,
            finished_at=_RECORDED_FINISHED_AT,
        ),
        RunBeforeRunTimes(
            run_id="before-failed",
            job_id="job-failed",
            status="failed",
            outcome=Outcome.build_failure(FailureReason.INFEASIBLE, _RECORDED_ERROR),
            network=network,
            created_at=_RECORDED_AT,
            finished_at=None,
        ),
    ]


def _build_gas_network() -> NetworkModel:
    """Written straight into the handover, so the scenario needs no warehouse."""
    network = NetworkModel(
        project_name="acme", name="baseline", framework_name=FRAMEWORK, timesteps=(SNAPSHOT,)
    )
    generator = ComponentModel(name="gas", component_type="Generator")
    network.add_or_replace(generator)
    generator.set_parameter(
        Parameter(attribute="p_max_pu", values=(0.9,)), capable=frozenset({"p_max_pu"})
    )
    return network


@when("a network is solved from a handover into a handover")
def _(lifecycle_context: LifecycleContext) -> None:
    runner = lifecycle_context.runner
    assert runner is not None, "no runner has been started"
    input_keys = build_handover_keys("workflow-run/run-7/load")
    write_input_handover(
        NetworkHandover.build_from_record(input_keys, _object_store()), _build_gas_network()
    )
    request = RunRequest(
        method="optimize",
        input=HandoverInput(framework=FRAMEWORK, keys=input_keys),
        target=HandoverTarget(keys=build_handover_keys("workflow-run/run-7/solve")),
    )
    lifecycle_context.run_id = runner.solve(request)


@when(parsers.parse('the run recorded as "{label}" is fetched'))
def _(
    lifecycle_context: LifecycleContext, run_details_context: RunDetailsContext, label: str
) -> None:
    run_id = run_details_context.by_label[label]
    lifecycle_context.response = get(_client(lifecycle_context), f"/api/runs/{run_id}")


def _time(run: dict[str, Any], name: str) -> datetime | None:
    value = run[name]
    return None if value is None else datetime.fromisoformat(value)


@then("the run was submitted, started and finished in that order")
def _(lifecycle_context: LifecycleContext) -> None:
    run = _body(lifecycle_context)
    submitted, started, finished = (
        _time(run, name) for name in ("submitted_at", "started_at", "finished_at")
    )
    assert submitted is not None and started is not None and finished is not None, run
    assert submitted <= started <= finished, run


@then("the run was submitted and finished, and never started")
def _(lifecycle_context: LifecycleContext) -> None:
    run = _body(lifecycle_context)
    submitted, finished = _time(run, "submitted_at"), _time(run, "finished_at")
    assert submitted is not None and finished is not None, run
    assert submitted <= finished, run
    assert run["started_at"] is None, run


@then("the run reports the times it was recorded with, and no start")
def _(lifecycle_context: LifecycleContext) -> None:
    run = _body(lifecycle_context)
    assert _time(run, "submitted_at") == datetime.fromisoformat(_RECORDED_AT), run
    assert _time(run, "finished_at") == datetime.fromisoformat(_RECORDED_FINISHED_AT), run
    assert run["started_at"] is None, run


@then("the run reports no start and no finish")
def _(lifecycle_context: LifecycleContext) -> None:
    run = _body(lifecycle_context)
    assert _time(run, "submitted_at") == datetime.fromisoformat(_RECORDED_AT), run
    assert (run["started_at"], run["finished_at"]) == (None, None), run


@then(
    parsers.parse(
        "the run reports an objective of {objective:g} and a solve time of {seconds:g} seconds"
    )
)
def _(lifecycle_context: LifecycleContext, objective: float, seconds: float) -> None:
    run = _body(lifecycle_context)
    assert (run["objective"], run["solve_seconds"]) == (objective, seconds), run


@then(parsers.parse('the run reports an objective of "{sentinel}"'))
def _(lifecycle_context: LifecycleContext, sentinel: str) -> None:
    run = _body(lifecycle_context)
    assert run["objective"] == sentinel, run


@then("the run reports no objective and no solve time")
def _(lifecycle_context: LifecycleContext) -> None:
    run = _body(lifecycle_context)
    assert (run["objective"], run["solve_seconds"]) == (None, None), run


@then("the run reports no failure reason")
def _(lifecycle_context: LifecycleContext) -> None:
    run = _body(lifecycle_context)
    assert (run["failure_reason"], run["error"]) == (None, None), run


@then(parsers.parse('the run reports failure reason "{reason}" and error "{error}"'))
def _(lifecycle_context: LifecycleContext, reason: str, error: str) -> None:
    run = _body(lifecycle_context)
    assert (run["failure_reason"], run["error"]) == (reason, error), run


@then("the run names no network and no output version")
def _(lifecycle_context: LifecycleContext) -> None:
    run = _body(lifecycle_context)
    assert (run["network"], run["output_version_id"]) == (None, None), run


@then("the run is listed as it reads")
def _(lifecycle_context: LifecycleContext) -> None:
    run = _body(lifecycle_context)
    network = run["network"]
    listing = get(
        _client(lifecycle_context),
        f"/api/runs?project={network['project']}&network={network['name']}",
    ).json()
    assert [item for item in listing["items"] if item["id"] == run["id"]] == [run], listing
