"""Deleting a workflow run with everything that it owns, through the WorkflowRuns port."""

from __future__ import annotations

from collections.abc import Callable
from datetime import UTC, datetime, timedelta

import pytest
import tz_ps_pypsa
from dbos import DBOS
from tz_ps_datawarehouse import RunFilter, RunRequest, WorkflowRunNotFoundError
from tz_ps_durable_runner.runtime import build_run_workflow_id
from tz_ps_models import (
    AuthoringStep,
    HandoverInput,
    HandoverKeys,
    HandoverTarget,
    NetworkRef,
    NetworkStatus,
    ObjectKey,
    RunRetention,
    VersionId,
    WorkflowRunRequest,
    WorkflowRunStatus,
)
from tz_ps_ports import WorkflowRuns
from tz_ps_pypsa.models import Generator
from tz_ps_testing.workflow_runs import RUN_PROJECT, get_finished_run
from tz_ps_workflow import Output, Var, Workflow, WorkflowRun
from tz_ps_workflow.steps import load, save, solve

from tz_ps_conductor import get_object_store, get_runner
from tz_ps_conductor.dependencies import get_workflow_run_store, get_workflow_runs
from tz_ps_conductor.network import Network
from tz_ps_conductor.project import Project

_HOURS = 24

_EVERY_RUN = RunRetention(kept_for=timedelta(days=30), keeps_earlier_runs=True)

_ONLY_THE_LATEST = RunRetention(kept_for=timedelta(days=30), keeps_earlier_runs=False)


def _save_one_bus(gas_mw: float) -> None:
    Project.create("Demo")
    network = Network(name="one-bus", framework=tz_ps_pypsa.FRAMEWORK_NAME)
    network.project_name = "Demo"
    network.timesteps = tuple(f"2030-01-01T{hour:02d}:00" for hour in range(_HOURS))
    network.add_component("Bus", "bus")
    network.add_component("Load", "demand", bus="bus", p_set=[60.0] * _HOURS)
    network.add_component("Generator", "gas", bus="bus", p_nom=gas_mw, marginal_cost=50.0)
    network.save(title="v1")


def _build_solve_and_save() -> Workflow:
    return (
        Workflow("raise-gas")
        .add_network_variable("base", framework="pypsa")
        .add_step("load", load, Var("base"))
        .add_step("solve", solve)
        .add_step("store", save, Output("solve").network, as_new_version_of=Var("base"))
    )


def _run(workflow: Workflow) -> WorkflowRun:
    return get_finished_run(
        workflow.run(project=RUN_PROJECT, base=NetworkRef(project="Demo", name="one-bus"))
    )


def _list_keys_under(prefix: str) -> list[str]:
    return sorted(get_object_store().iterate_keys_under(ObjectKey(prefix)))


def _build_engine() -> WorkflowRuns:
    engine = get_workflow_runs()
    assert engine is not None
    return engine


def _at(run: WorkflowRun, days: int) -> datetime:
    finished = get_workflow_run_store().get(run.run_id).finished_at
    assert finished is not None
    return finished + timedelta(days=days)


def test_a_run_past_its_age_leaves_no_record() -> None:
    _save_one_bus(gas_mw=200.0)
    run = _run(_build_solve_and_save())

    discarded = _build_engine().discard_expired_runs(_EVERY_RUN, _at(run, 31))

    assert discarded == [run.run_id]
    with pytest.raises(WorkflowRunNotFoundError):
        get_workflow_run_store().get(run.run_id)


def test_a_discarded_run_leaves_no_solve_run() -> None:
    _save_one_bus(gas_mw=200.0)
    run = _run(_build_solve_and_save())
    assert get_runner().runs.list(RunFilter(workflow_run_id=run.run_id))

    _build_engine().discard_expired_runs(_EVERY_RUN, _at(run, 31))

    assert get_runner().runs.list(RunFilter(workflow_run_id=run.run_id)) == []


def test_a_discarded_run_leaves_no_object_of_its_own() -> None:
    _save_one_bus(gas_mw=200.0)
    run = _run(_build_solve_and_save())
    assert _list_keys_under(f"workflow-run/{run.run_id}")

    _build_engine().discard_expired_runs(_EVERY_RUN, _at(run, 31))

    assert _list_keys_under(f"workflow-run/{run.run_id}") == []


def _describe_versions() -> list[tuple[VersionId, AuthoringStep | None, NetworkStatus]]:
    """The identity, the step that wrote it and the outcome, for each version of the saved
    network. The identity alone would pass for a version the sweep had emptied."""
    return [
        (version.version_id, version.authoring_step, version.status)
        for version in Project.get("Demo").list_versions("one-bus")
    ]


def _read_gas_capacity(version_id: VersionId) -> float | None:
    network = Project.get("Demo").get_network("one-bus", version_id=version_id)
    gas = network.model.find_component_of_class(Generator, "gas")
    assert gas is not None
    return gas.p_nom


def test_a_discarded_run_leaves_the_version_that_it_saved() -> None:
    _save_one_bus(gas_mw=200.0)
    run = _run(_build_solve_and_save())
    saved = _describe_versions()
    solved = _read_gas_capacity(saved[-1][0])

    _build_engine().discard_expired_runs(_EVERY_RUN, _at(run, 31))

    assert _describe_versions() == saved
    assert _read_gas_capacity(saved[-1][0]) == solved


def test_a_discarded_run_leaves_its_code_object() -> None:
    """A code object is a few kilobytes, and the launch writes it before the record, so a
    sweep that deleted one could delete the code of a run that is still starting."""
    _save_one_bus(gas_mw=200.0)
    run = _run(_build_solve_and_save())
    code_hash = get_workflow_run_store().get(run.run_id).request.code_hash

    _build_engine().discard_expired_runs(_EVERY_RUN, _at(run, 31))

    assert f"workflow-code/{code_hash}.py" in _list_keys_under("workflow-code")


def test_a_run_inside_its_age_is_left_alone() -> None:
    _save_one_bus(gas_mw=200.0)
    run = _run(_build_solve_and_save())

    assert _build_engine().discard_expired_runs(_EVERY_RUN, _at(run, 29)) == []
    assert get_workflow_run_store().get(run.run_id).status is WorkflowRunStatus.SUCCEEDED


def test_the_free_plan_keeps_only_the_latest_run_of_a_workflow() -> None:
    _save_one_bus(gas_mw=200.0)
    workflow = _build_solve_and_save()
    first = _run(workflow)
    second = _run(workflow)

    discarded = _build_engine().discard_expired_runs(_ONLY_THE_LATEST, _at(second, 0))

    assert discarded == [first.run_id]
    assert get_workflow_run_store().get(second.run_id).run_id == second.run_id
    assert _list_keys_under(f"workflow-run/{first.run_id}") == []


def test_a_discarded_run_leaves_the_objects_of_a_kept_run() -> None:
    """Only the run's own prefix goes, so the run that the free plan keeps still reads its
    outputs."""
    # Arrange
    _save_one_bus(gas_mw=200.0)
    workflow = _build_solve_and_save()
    _run(workflow)
    second = _run(workflow)
    kept = _list_keys_under(f"workflow-run/{second.run_id}")
    assert kept

    # Act
    _build_engine().discard_expired_runs(_ONLY_THE_LATEST, _at(second, 0))

    # Assert
    assert _list_keys_under(f"workflow-run/{second.run_id}") == kept


def test_a_live_run_is_never_discarded() -> None:
    """A queued run has no ``finished_at``, so no age reaches it."""
    _save_one_bus(gas_mw=200.0)
    store = get_workflow_run_store()
    request = WorkflowRunRequest(
        project="Demo", workflow_name="raise-gas", code_hash="abc", values={}
    )
    store.create("queued-for-ever", request, executor_id="executor-1")

    discarded = _build_engine().discard_expired_runs(_EVERY_RUN, datetime(2200, 1, 1, tzinfo=UTC))

    assert discarded == []
    assert store.get("queued-for-ever").status is WorkflowRunStatus.QUEUED


def test_a_deletion_that_stops_after_the_solves_finishes_on_the_next_call(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    # Arrange
    _save_one_bus(gas_mw=200.0)
    run = _run(_build_solve_and_save())
    engine = _build_engine()
    monkeypatch.setattr(get_object_store(), "discard", _raise_once(get_object_store().discard))

    # Act
    with pytest.raises(_ObjectStoreFailure):
        engine.discard_expired_runs(_EVERY_RUN, _at(run, 31))
    monkeypatch.undo()

    # Assert
    assert engine.discard_expired_runs(_EVERY_RUN, _at(run, 31)) == [run.run_id]
    assert _list_keys_under(f"workflow-run/{run.run_id}") == []
    with pytest.raises(WorkflowRunNotFoundError):
        get_workflow_run_store().get(run.run_id)


class _ObjectStoreFailure(Exception):
    pass


def _raise_once(discard: Callable[[ObjectKey], None]) -> Callable[[ObjectKey], None]:
    failed = False

    def discard_or_fail(key: ObjectKey) -> None:
        nonlocal failed
        if not failed:
            failed = True
            raise _ObjectStoreFailure(key)
        discard(key)

    return discard_or_fail


def test_a_discarded_run_leaves_no_durable_workflow_of_its_own() -> None:
    _save_one_bus(gas_mw=200.0)
    run = _run(_build_solve_and_save())
    workflow_id = build_run_workflow_id(run.run_id)
    assert DBOS.list_workflows(workflow_ids=[workflow_id])

    _build_engine().discard_expired_runs(_EVERY_RUN, _at(run, 31))

    assert DBOS.list_workflows(workflow_ids=[workflow_id]) == []


def test_a_discarded_run_leaves_no_durable_workflow_of_its_solves() -> None:
    # Arrange
    _save_one_bus(gas_mw=200.0)
    run = _run(_build_solve_and_save())
    solved = get_runner().runs.list(RunFilter(workflow_run_id=run.run_id))
    solve_workflows = [
        job.workflow_id
        for view in solved
        for job in get_runner().runs.list_jobs(view.run.run_id)
        if job.workflow_id is not None
    ]
    assert solve_workflows

    # Act
    _build_engine().discard_expired_runs(_EVERY_RUN, _at(run, 31))

    # Assert
    assert DBOS.list_workflows(workflow_ids=solve_workflows) == []


def test_a_run_whose_solve_is_still_running_is_kept_until_that_solve_ends() -> None:
    """A cancelled run records its end while its solve runs on, so deleting it would
    delete the rows that the running solve records its outcome into."""
    # Arrange
    _save_one_bus(gas_mw=200.0)
    store = get_workflow_run_store()
    request = WorkflowRunRequest(
        project="Demo", workflow_name="raise-gas", code_hash="abc", values={}
    )
    store.create("cancelled", request, executor_id="executor-1")
    store.mark_running("cancelled")
    store.record_outcome("cancelled", "executor-1", WorkflowRunStatus.CANCELLED)
    solve = get_runner().runs.submit(_build_handover_request(), workflow_run_id="cancelled")

    # Act
    kept = _build_engine().discard_expired_runs(_EVERY_RUN, _at_the_end_of("cancelled", days=31))

    # Assert
    assert kept == []
    assert store.get("cancelled").run_id == "cancelled"
    assert get_runner().runs.exists(solve.run_id)


def test_the_next_sweep_discards_the_run_once_its_solve_has_ended() -> None:
    # Arrange
    _save_one_bus(gas_mw=200.0)
    store = get_workflow_run_store()
    request = WorkflowRunRequest(
        project="Demo", workflow_name="raise-gas", code_hash="abc", values={}
    )
    store.create("cancelled", request, executor_id="executor-1")
    store.mark_running("cancelled")
    store.record_outcome("cancelled", "executor-1", WorkflowRunStatus.CANCELLED)
    solve = get_runner().runs.submit(_build_handover_request(), workflow_run_id="cancelled")
    engine = _build_engine()
    assert engine.discard_expired_runs(_EVERY_RUN, _at_the_end_of("cancelled", days=31)) == []

    # Act
    get_runner().runs.mark_cancelled(get_runner().runs.get_latest_job(solve.run_id).job_id)

    # Assert
    assert engine.discard_expired_runs(_EVERY_RUN, _at_the_end_of("cancelled", days=31)) == [
        "cancelled"
    ]
    with pytest.raises(WorkflowRunNotFoundError):
        store.get("cancelled")


def _build_handover_request() -> RunRequest:
    keys = HandoverKeys(
        topology=ObjectKey("workflow-run/cancelled/solve/input/topology.json"),
        series=ObjectKey("workflow-run/cancelled/solve/input/series.parquet"),
    )
    target = HandoverKeys(
        topology=ObjectKey("workflow-run/cancelled/solve/output/topology.json"),
        series=ObjectKey("workflow-run/cancelled/solve/output/series.parquet"),
    )
    return RunRequest(
        input=HandoverInput(framework="pypsa", keys=keys),
        target=HandoverTarget(keys=target),
        method="optimize",
    )


def _at_the_end_of(run_id: str, *, days: int) -> datetime:
    finished = get_workflow_run_store().get(run_id).finished_at
    assert finished is not None
    return finished + timedelta(days=days)
