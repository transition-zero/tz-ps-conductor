from __future__ import annotations

import json
import subprocess
from pathlib import Path
from typing import Any

import pytest
import tz_ps_pypsa
from tz_ps_datawarehouse import RunRequest, StorageConfig, build_solved_network_writer
from tz_ps_models import (
    DimensionLabel,
    FailureReason,
    HandoverInput,
    HandoverTarget,
    InvalidSolveParamsError,
    LogSource,
    NetworkDimension,
    NetworkRef,
    NetworkStatus,
    ObjectKey,
    StepRecord,
    StepStatus,
    UnknownFrameworkError,
    WorkflowRunStatus,
)
from tz_ps_models.errors import LabelRequiredError
from tz_ps_models.run_values import RunValuesQuery
from tz_ps_ports import (
    InProcessStepRecorder,
    NetworkHandover,
    ObjectStore,
    SolveError,
    SolverDependencies,
    SolveRequest,
)
from tz_ps_runner import HandoverSpace, SolverRegistry
from tz_ps_testing.handover_keys import build_handover_keys, build_handover_keys_with_run_values
from tz_ps_testing.workflow_runs import RUN_PROJECT, get_finished_run, list_step_keys_and_statuses
from tz_ps_testing.workflow_steps import append_component_values, append_solve_result
from tz_ps_workflow import Output, Var, Workflow, WorkflowRun, get_workflow_run
from tz_ps_workflow._durable_runs import WorkflowEngine
from tz_ps_workflow.steps import OnInfeasible, SolveResult, load, save, solve

from tests.support.waits import TIMEOUT_SECONDS, wait_until
from tz_ps_conductor import dependencies, get_object_store, get_runner
from tz_ps_conductor.dependencies import (
    get_config,
    get_measures_retry_token,
    get_warehouse,
    get_workflow_run_executor,
    get_workflow_run_store,
)
from tz_ps_conductor.measures_backfill import MEASURES_JOB, MeasuresBackfill
from tz_ps_conductor.network import Network
from tz_ps_conductor.project import Project

_HOURS = 24

# 23 hours at 60 MW and one at 100 MW.
_LOAD_MWH = 23 * 60.0 + 100.0


_SCENARIOS = NetworkDimension(
    name="scenario",
    labels=(DimensionLabel(key="low", name="Low"), DimensionLabel(key="high", name="High")),
    data={"weight": (0.5, 0.5)},
)


def _save_one_bus(gas_mw: float, dimensions: tuple[NetworkDimension, ...] = ()) -> None:
    """One bus, 24 hours, a load that peaks at 100 MW, and one gas generator."""
    Project.create("Demo")
    network = Network(name="one-bus", framework=tz_ps_pypsa.FRAMEWORK_NAME)
    network.project_name = "Demo"
    network.timesteps = tuple(f"2030-01-01T{hour:02d}:00" for hour in range(_HOURS))
    network.add_component("Bus", "bus")
    load_mw = [60.0 + 40.0 * (hour == 18) for hour in range(_HOURS)]
    network.add_component("Load", "demand", bus="bus", p_set=load_mw)
    network.add_component("Generator", "gas", bus="bus", p_nom=gas_mw, marginal_cost=50.0)
    network.dimensions = dimensions
    network.save(title="v1")


def _build_one_solve(**solve_arguments: object) -> Workflow:
    return (
        Workflow("one-solve")
        .add_network_variable("base", framework="pypsa")
        .add_variable("kept", str)
        .add_step("load", load, Var("base"))
        .add_step("solve", solve, **solve_arguments)
        .add_step("keep", append_solve_result, path=Var("kept"))
    )


def _run(workflow: Workflow, kept: Path, **run_arguments: Any) -> WorkflowRun:
    return get_finished_run(
        workflow.run(
            project=RUN_PROJECT,
            base=NetworkRef(project="Demo", name="one-bus"),
            kept=str(kept),
            **run_arguments,
        ),
        seconds=TIMEOUT_SECONDS,
    )


def _read_kept(kept: Path) -> dict[str, Any]:
    (line,) = kept.read_text(encoding="utf-8").splitlines()
    result: dict[str, Any] = json.loads(line)
    return result


def _get_step(run: WorkflowRun, step_key: str) -> StepRecord:
    return next(record for record in run.list_step_statuses() if record.step_key == step_key)


def _list_keys_under(prefix: str) -> list[str]:
    return sorted(get_object_store().iterate_keys_under(ObjectKey(prefix)))


def test_a_feasible_solve_answers_its_objective_and_the_solved_network(tmp_path: Path) -> None:
    # Arrange
    _save_one_bus(gas_mw=200.0)
    kept = tmp_path / "kept.jsonl"

    # Act
    run = _run(_build_one_solve(), kept)

    # Assert
    assert run.get_status().status is WorkflowRunStatus.SUCCEEDED
    assert list_step_keys_and_statuses(run) == [
        ("load", StepStatus.SUCCEEDED),
        ("solve", StepStatus.SUCCEEDED),
        ("keep", StepStatus.SUCCEEDED),
    ]
    result = _read_kept(kept)
    # 23 hours at 60 MW and one at 100 MW, at 50 per MWh.
    assert (result["is_feasible"], result["detail"]) == (True, None)
    assert result["objective"] == pytest.approx(50.0 * (23 * 60.0 + 100.0))
    assert result["network"]["status"] == NetworkStatus.SUCCEEDED.value
    assert result["network"]["objective"] == pytest.approx(result["objective"])


def test_the_solve_writes_its_handover_under_the_run_and_its_step_key(tmp_path: Path) -> None:
    """The input handover goes when the step ends, and the record names the target, so one
    copy of the solved network is left; decision 4 of
    ``docs/specs/2026-11-03-workflow-step-previews-design.md``."""
    _save_one_bus(gas_mw=200.0)

    run = _run(_build_one_solve(), tmp_path / "kept.jsonl")

    prefix = f"workflow-run/{run.run_id}/solve"
    written = [key for key in _list_keys_under(prefix) if f"{prefix}/recorded/" not in key]
    assert written == [
        f"{prefix}/output/run_values.parquet",
        f"{prefix}/output/series.parquet",
        f"{prefix}/output/topology.json",
        f"{prefix}/preview.json",
    ]


def test_the_recorded_result_of_the_solve_keeps_its_run_values(tmp_path: Path) -> None:
    # Arrange
    _save_one_bus(gas_mw=200.0)
    run = _run(_build_one_solve(), tmp_path / "kept.jsonl")

    # Act
    output = run.get_step_output("solve")

    # Assert
    assert isinstance(output, SolveResult)
    supply = output.network.calculate_derived_value("sum(supply(Generator))")
    assert float(supply.values[0, 0]) == pytest.approx(_LOAD_MWH)


def _save_a_network_whose_stochastic_scenarios_differ() -> None:
    """Gas costs 60 in "low" and 100 in "high", so the cost of running it differs by
    stochastic scenario."""
    Project.create("Demo")
    network = Network(name="one-bus", framework=tz_ps_pypsa.FRAMEWORK_NAME)
    network.project_name = "Demo"
    network.timesteps = tuple(f"2030-01-01T{hour:02d}:00" for hour in range(4))
    network.add_component("Bus", "bus")
    network.add_component("Load", "demand", bus="bus", p_set=1.0)
    network.add_component("Generator", "gas", bus="bus", p_nom=10.0, marginal_cost=60.0)
    network.dimensions = (_SCENARIOS,)
    network.get_component_handle("Generator", "gas").set_member(
        "marginal_cost", 100.0, scenario="high"
    )
    network.save(title="v1")


def _run_the_measures_job() -> None:
    handovers = HandoverSpace(
        get_object_store(), build_solved_network_writer(get_config(StorageConfig))
    )
    backfill = MeasuresBackfill(
        get_warehouse(), get_runner().solvers, handovers, get_measures_retry_token()
    )
    while backfill.run_scheduled_job(MEASURES_JOB.name):
        pass


def _list_git_names_of_run_values(version: str) -> list[str]:
    """The tree entries and refs that hold run values under any name. Written out, and not
    imported: the names an app released before stochastic scenarios reads are among them."""
    root = Path(get_config(StorageConfig).resolved_root_path)
    (repository,) = {path.parent for path in root.rglob(".git")}

    def run_git(*arguments: str) -> list[str]:
        return subprocess.run(
            ["git", "-C", str(repository), *arguments], capture_output=True, check=True, text=True
        ).stdout.splitlines()

    entries = run_git("ls-tree", "-r", "--name-only", version)
    refs = run_git("for-each-ref", "--format=%(refname)", "refs/tz-ps-warehouse/")
    return [name for name in (*entries, *refs) if "run_values" in name or "run-values" in name]


def _read_opex(coordinates: dict[str, str]) -> list[float]:
    table = Project.get("Demo").read_run_values(
        "one-bus", RunValuesQuery(names=frozenset({"opex"}), coordinates=coordinates)
    )
    return [group.total for group in table.groups]


def _run_solve_and_save() -> WorkflowRun:
    workflow = (
        Workflow("solve-and-save")
        .add_network_variable("base", framework="pypsa")
        .add_step("load", load, Var("base"))
        .add_step("solve", solve)
        .add_step("save", save, Output("solve").network, as_new_version_of=Var("base"))
    )
    base = NetworkRef(project="Demo", name="one-bus")
    return get_finished_run(workflow.run(project=RUN_PROJECT, base=base), seconds=TIMEOUT_SECONDS)


def test_the_solve_of_a_network_with_stochastic_scenarios_keeps_no_run_values_in_its_output() -> (
    None
):
    """A solve step names its run values under the key an app released before stochastic
    scenarios reads, and that app adds the rows of every stochastic scenario."""
    # Arrange
    _save_a_network_whose_stochastic_scenarios_differ()

    # Act
    run = _run_solve_and_save()

    # Assert
    assert run.get_status().status is WorkflowRunStatus.SUCCEEDED
    output = run.get_step_output("solve")
    assert isinstance(output, SolveResult)
    assert output.is_feasible
    assert not output.network.has_run_values
    written = _list_keys_under(f"workflow-run/{run.run_id}")
    assert [key for key in written if "run_values" in key] == []


def test_a_version_saved_from_such_a_solve_gets_its_measures_for_each_stochastic_scenario() -> None:
    # Arrange
    _save_a_network_whose_stochastic_scenarios_differ()
    run = _run_solve_and_save()
    assert run.get_status().status is WorkflowRunStatus.SUCCEEDED
    saved = str(Project.get("Demo").get_network_record("one-bus").version.version_id)
    assert _list_git_names_of_run_values(saved) == []

    # Act
    _run_the_measures_job()

    # Assert
    assert _list_git_names_of_run_values(saved) == [
        f"refs/tz-ps-warehouse/run-values-by-label/{saved}"
    ]
    (low,) = _read_opex({"scenario": "low"})
    (high,) = _read_opex({"scenario": "high"})
    assert low == pytest.approx(4 * 60.0)
    assert high == pytest.approx(4 * 100.0)
    with pytest.raises(LabelRequiredError):
        _read_opex({})


def test_an_infeasible_solve_with_continue_is_a_result_that_keeps_its_reason(
    tmp_path: Path,
) -> None:
    # Arrange
    _save_one_bus(gas_mw=30.0)
    kept = tmp_path / "kept.jsonl"

    # Act
    run = _run(_build_one_solve(on_infeasible=OnInfeasible.CONTINUE), kept)

    # Assert
    assert run.get_status().status is WorkflowRunStatus.SUCCEEDED
    assert list_step_keys_and_statuses(run) == [
        ("load", StepStatus.SUCCEEDED),
        ("solve", StepStatus.INFEASIBLE),
        ("keep", StepStatus.SUCCEEDED),
    ]
    result = _read_kept(kept)
    assert (result["is_feasible"], result["objective"]) == (False, None)
    assert "infeasible" in result["detail"]
    assert _get_step(run, "solve").detail == result["detail"]
    assert result["network"] == {"status": NetworkStatus.INFEASIBLE.value, "objective": None}


def test_an_infeasible_solve_s_result_names_a_run_whose_log_holds_the_solver_output(
    tmp_path: Path,
) -> None:
    # Arrange
    _save_one_bus(gas_mw=30.0)
    kept = tmp_path / "kept.jsonl"

    # Act
    _run(_build_one_solve(on_infeasible=OnInfeasible.CONTINUE), kept)

    # Assert
    log = get_runner().runs.read_log(_read_kept(kept)["run_id"], limit=1000)
    solver_lines = [line.text for line in log.lines if line.source == LogSource.SOLVER]
    assert any("infeasible" in text.lower() for text in solver_lines)


def test_an_infeasible_solve_fails_the_run_by_default(tmp_path: Path) -> None:
    # Arrange
    _save_one_bus(gas_mw=30.0)
    kept = tmp_path / "kept.jsonl"

    # Act
    run = _run(_build_one_solve(), kept)

    # Assert
    assert run.get_status().status is WorkflowRunStatus.FAILED
    failed = _get_step(run, "solve")
    assert (failed.status, failed.error_type) == (StepStatus.FAILED, "SolveFailedError")
    assert failed.error_message is not None and "infeasible" in failed.error_message
    assert not kept.exists()


def test_an_infeasible_solve_that_fails_leaves_no_object_of_its_own(tmp_path: Path) -> None:
    """The end of a run reaches a handover only through a recorded output, and a step that
    fails records none, so the step frees its input and its target itself. A step that fails
    writes no preview either."""
    _save_one_bus(gas_mw=30.0)

    run = _run(_build_one_solve(), tmp_path / "kept.jsonl")

    assert _list_keys_under(f"workflow-run/{run.run_id}/solve") == []


def test_a_solve_whose_result_read_fails_keeps_its_target(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """The solve itself succeeded, and a replay of the step gets that same solve run through
    its idempotency key and writes no target, so the target is the only copy of the result."""
    _save_one_bus(gas_mw=200.0)

    def _raise_a_store_error(*arguments: object) -> None:
        raise OSError("the object store is unreachable")

    monkeypatch.setattr("tz_ps_workflow.steps._build_solve_result", _raise_a_store_error)
    run = _run(_build_one_solve(), tmp_path / "kept.jsonl")

    assert run.get_status().status is WorkflowRunStatus.FAILED
    assert _list_keys_under(f"workflow-run/{run.run_id}/solve/output") == [
        f"workflow-run/{run.run_id}/solve/output/run_values.parquet",
        f"workflow-run/{run.run_id}/solve/output/series.parquet",
        f"workflow-run/{run.run_id}/solve/output/topology.json",
    ]


def test_a_solve_whose_input_discard_fails_still_answers_its_result(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Freeing storage must not change the outcome of a solve. The store itself refuses, so
    the test holds whatever function owns the policy."""
    _save_one_bus(gas_mw=200.0)
    object_store = get_object_store()
    discard = object_store.discard

    def _refuse_an_input(key: ObjectKey) -> None:
        if "/input/" in key:
            raise OSError("the object store is unreachable")
        discard(key)

    monkeypatch.setattr(object_store, "discard", _refuse_an_input)
    run = _run(_build_one_solve(), tmp_path / "kept.jsonl")

    assert run.get_status().status is WorkflowRunStatus.SUCCEEDED
    assert _get_step(run, "solve").status is StepStatus.SUCCEEDED
    assert _list_keys_under(f"workflow-run/{run.run_id}/solve/input") != []


def test_a_refused_input_topology_still_frees_the_input_series(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """One object the store refuses must not keep the other object of the same input."""
    _save_one_bus(gas_mw=200.0)
    object_store = get_object_store()
    discard = object_store.discard

    def _refuse_the_topology(key: ObjectKey) -> None:
        if key.endswith("/input/topology.json"):
            raise OSError("the object store is unreachable")
        discard(key)

    monkeypatch.setattr(object_store, "discard", _refuse_the_topology)
    run = _run(_build_one_solve(), tmp_path / "kept.jsonl")

    prefix = f"workflow-run/{run.run_id}/solve/input"
    assert _list_keys_under(prefix) == [f"{prefix}/topology.json"]


class _TimingOutSolver:
    framework = tz_ps_pypsa.FRAMEWORK_NAME

    def is_provisioned(self) -> bool:
        return True

    def solve(self, request: SolveRequest) -> NetworkHandover:
        raise SolveError(FailureReason.TIMED_OUT, detail="HiGHS stopped at its time limit")


def _build_timing_out_solvers(storage: StorageConfig, object_store: ObjectStore) -> SolverRegistry:
    solvers = SolverRegistry(SolverDependencies(object_store))
    solvers.add_solver(_TimingOutSolver())
    return solvers


def test_a_timed_out_solve_with_continue_fails_the_run(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    # Arrange
    _save_one_bus(gas_mw=200.0)
    monkeypatch.setattr(dependencies, "build_solvers", _build_timing_out_solvers)
    kept = tmp_path / "kept.jsonl"

    # Act
    run = _run(_build_one_solve(on_infeasible=OnInfeasible.CONTINUE), kept)

    # Assert
    assert run.get_status().status is WorkflowRunStatus.FAILED
    failed = _get_step(run, "solve")
    assert (failed.status, failed.error_type) == (StepStatus.FAILED, "SolveFailedError")
    assert failed.error_message is not None and "timed_out" in failed.error_message
    assert not kept.exists()


def test_a_solve_with_params_the_framework_does_not_declare_fails_before_it_writes_a_handover(
    tmp_path: Path,
) -> None:
    # Arrange
    _save_one_bus(gas_mw=200.0)

    # Act
    run = _run(_build_one_solve(params={"no_such_option": 1}), tmp_path / "kept.jsonl")

    # Assert
    failed = _get_step(run, "solve")
    assert (failed.status, failed.error_type) == (StepStatus.FAILED, "InvalidSolveParamsError")
    assert _list_keys_under(f"workflow-run/{run.run_id}/solve") == []


def test_a_solve_with_declared_params_passes_them_to_its_run(tmp_path: Path) -> None:
    # Arrange
    _save_one_bus(gas_mw=200.0)
    kept = tmp_path / "kept.jsonl"

    # Act
    _run(_build_one_solve(params={"threads": 1}), kept)

    # Assert
    assert get_runner().get_run(_read_kept(kept)["run_id"]).solve_params == {"threads": 1}


def test_a_replayed_submission_of_the_solve_gets_the_same_run(tmp_path: Path) -> None:
    # Arrange
    _save_one_bus(gas_mw=200.0)
    kept = tmp_path / "kept.jsonl"
    run = _run(_build_one_solve(), kept)
    prefix = f"workflow-run/{run.run_id}/solve"
    framework = Project.get("Demo").get_network("one-bus").framework_name
    request = RunRequest(
        method="optimize",
        input=HandoverInput(framework=framework, keys=build_handover_keys(f"{prefix}/input")),
        target=HandoverTarget(keys=build_handover_keys_with_run_values(f"{prefix}/output")),
    )

    # Act
    replayed = get_runner().solve(request, idempotency_key=f"workflow:{run.run_id}:solve")

    # Assert
    assert replayed == _read_kept(kept)["run_id"]


def test_a_solve_takes_the_run_s_solve_params_for_its_framework(tmp_path: Path) -> None:
    # Arrange
    _save_one_bus(gas_mw=200.0)
    kept = tmp_path / "kept.jsonl"

    # Act
    _run(_build_one_solve(), kept, solve_params={tz_ps_pypsa.FRAMEWORK_NAME: {"threads": 1}})

    # Assert
    assert get_runner().get_run(_read_kept(kept)["run_id"]).solve_params == {"threads": 1}


def test_a_solve_s_own_params_win_over_the_run_s(tmp_path: Path) -> None:
    # Arrange
    _save_one_bus(gas_mw=200.0)
    kept = tmp_path / "kept.jsonl"
    run_params = {"threads": 2, "transmission_losses": 1}

    # Act
    _run(
        _build_one_solve(params={"threads": 1}),
        kept,
        solve_params={tz_ps_pypsa.FRAMEWORK_NAME: run_params},
    )

    # Assert
    solve_params = get_runner().get_run(_read_kept(kept)["run_id"]).solve_params
    assert solve_params == {"threads": 1, "transmission_losses": 1}


def test_a_run_answers_the_solve_params_it_started_with(tmp_path: Path) -> None:
    _save_one_bus(gas_mw=200.0)
    given = {tz_ps_pypsa.FRAMEWORK_NAME: {"threads": 1}}

    run = _run(_build_one_solve(), tmp_path / "kept.jsonl", solve_params=given)

    assert run.solve_params == given


def test_the_store_keeps_a_run_s_solve_params(tmp_path: Path) -> None:
    _save_one_bus(gas_mw=200.0)
    given = {tz_ps_pypsa.FRAMEWORK_NAME: {"threads": 1}}

    run = _run(_build_one_solve(), tmp_path / "kept.jsonl", solve_params=given)

    assert get_workflow_run_store().get(run.run_id).request.solve_params == given


def test_a_handle_by_run_id_reads_the_stored_solve_params(tmp_path: Path) -> None:
    _save_one_bus(gas_mw=200.0)
    given = {tz_ps_pypsa.FRAMEWORK_NAME: {"threads": 1}}
    started = _run(_build_one_solve(), tmp_path / "kept.jsonl", solve_params=given)

    run = get_workflow_run(started.run_id)

    assert run.solve_params == given


def test_a_run_that_the_engine_reads_from_the_store_solves_with_its_stored_solve_params(
    tmp_path: Path,
) -> None:
    # Arrange
    _save_one_bus(gas_mw=200.0)
    kept = tmp_path / "kept.jsonl"
    given = {tz_ps_pypsa.FRAMEWORK_NAME: {"threads": 1}}
    started = _run(_build_one_solve(), kept, solve_params=given)
    store = get_workflow_run_store()
    recovered = f"{started.run_id}-recovered"
    # This process's own executor, so that no take-over runs the copy beside the call below.
    executor_id = get_workflow_run_executor().executor_id
    store.create(recovered, store.get(started.run_id).request, executor_id=executor_id)

    # Act
    WorkflowEngine(store, get_object_store()).run(recovered, InProcessStepRecorder())

    # Assert
    _, line = kept.read_text(encoding="utf-8").splitlines()
    assert get_runner().get_run(json.loads(line)["run_id"]).solve_params == {"threads": 1}


def _submit_the_solve_before_targets_named_run_values(run_id: str) -> str:
    prefix = f"workflow-run/{run_id}/solve"
    network = Project.get("Demo").get_network("one-bus")
    network.write_handover(build_handover_keys(f"{prefix}/input"))
    request = RunRequest(
        method="optimize",
        input=HandoverInput(
            framework=network.framework_name, keys=build_handover_keys(f"{prefix}/input")
        ),
        target=HandoverTarget(keys=build_handover_keys(f"{prefix}/output")),
    )
    solve_run_id = get_runner().solve(request, idempotency_key=f"workflow:{run_id}:solve")
    wait_until(lambda: get_runner().find_outcome(solve_run_id) is not None, "the earlier solve")
    return solve_run_id


def test_a_solve_step_that_meets_a_run_submitted_before_targets_named_run_values_takes_it(
    tmp_path: Path,
) -> None:
    # Arrange
    _save_one_bus(gas_mw=200.0)
    kept = tmp_path / "kept.jsonl"
    started = _run(_build_one_solve(), kept)
    store = get_workflow_run_store()
    recovered = f"{started.run_id}-recovered"
    executor_id = get_workflow_run_executor().executor_id
    store.create(recovered, store.get(started.run_id).request, executor_id=executor_id)
    submitted_before = _submit_the_solve_before_targets_named_run_values(recovered)

    # Act
    WorkflowEngine(store, get_object_store()).run(recovered, InProcessStepRecorder())

    # Assert
    assert store.get(recovered).status is WorkflowRunStatus.SUCCEEDED
    _, line = kept.read_text(encoding="utf-8").splitlines()
    assert json.loads(line)["run_id"] == submitted_before


def test_a_run_refuses_solve_params_its_framework_does_not_offer_before_it_starts(
    tmp_path: Path,
) -> None:
    # Arrange
    _save_one_bus(gas_mw=200.0)
    workflow = _build_one_solve()

    # Act
    with pytest.raises(InvalidSolveParamsError) as refused:
        workflow.run(
            project=RUN_PROJECT,
            base=NetworkRef(project="Demo", name="one-bus"),
            kept=str(tmp_path / "kept.jsonl"),
            solve_params={tz_ps_pypsa.FRAMEWORK_NAME: {"threads": 0}},
        )

    # Assert
    assert [failure.param for failure in refused.value.failures] == [
        f"{tz_ps_pypsa.FRAMEWORK_NAME}.threads"
    ]
    assert _list_keys_under("workflow-run") == []


def test_a_run_refuses_solve_params_for_a_framework_nothing_registers(tmp_path: Path) -> None:
    _save_one_bus(gas_mw=200.0)
    workflow = _build_one_solve()

    with pytest.raises(UnknownFrameworkError):
        workflow.run(
            project=RUN_PROJECT,
            base=NetworkRef(project="Demo", name="one-bus"),
            kept=str(tmp_path / "kept.jsonl"),
            solve_params={"no-such-framework": {}},
        )


def test_a_run_refuses_two_solve_params_keys_that_name_one_framework(tmp_path: Path) -> None:
    # Arrange
    _save_one_bus(gas_mw=200.0)
    workflow = _build_one_solve()

    # Act
    with pytest.raises(InvalidSolveParamsError) as refused:
        workflow.run(
            project=RUN_PROJECT,
            base=NetworkRef(project="Demo", name="one-bus"),
            kept=str(tmp_path / "kept.jsonl"),
            solve_params={"PyPSA": {"threads": 1}, "pypsa": {"threads": 2}},
        )

    # Assert
    assert [failure.param for failure in refused.value.failures] == ["pypsa"]


def _save_one_bus_building_gas() -> None:
    """The gas generator is extendable, so the solve builds the 100 MW peak."""
    Project.create("Demo")
    network = Network(name="one-bus", framework=tz_ps_pypsa.FRAMEWORK_NAME)
    network.project_name = "Demo"
    network.timesteps = tuple(f"2030-01-01T{hour:02d}:00" for hour in range(_HOURS))
    network.add_component("Bus", "bus")
    load_mw = [60.0 + 40.0 * (hour == 18) for hour in range(_HOURS)]
    network.add_component("Load", "demand", bus="bus", p_set=load_mw)
    network.add_component(
        "Generator",
        "gas",
        bus="bus",
        p_nom_extendable=True,
        capital_cost=1.0,
        marginal_cost=50.0,
    )
    network.save(title="v1")


def test_a_solve_step_that_ticks_a_fix_writes_the_fixed_inputs_into_its_target(
    tmp_path: Path,
) -> None:
    # Arrange
    _save_one_bus_building_gas()
    kept = tmp_path / "kept.jsonl"
    workflow = (
        Workflow("one-fixed-solve")
        .add_network_variable("base", framework="pypsa")
        .add_variable("kept", str)
        .add_step("load", load, Var("base"))
        .add_step("solve", solve, params={"fix_optimal_capacities": True})
        .add_step(
            "keep",
            append_component_values,
            path=Var("kept"),
            component_type="Generator",
            name="gas",
            attributes=["p_nom", "p_nom_opt", "p_nom_extendable"],
        )
    )

    # Act
    run = _run(workflow, kept)

    # Assert
    assert run.get_status().status is WorkflowRunStatus.SUCCEEDED
    held = _read_kept(kept)
    assert held["p_nom_opt"] == [pytest.approx(100.0)]
    assert held["p_nom"] == held["p_nom_opt"]
    assert held["p_nom_extendable"] == [0.0]


def test_a_run_refuses_a_fix_in_its_solve_params_before_it_starts(tmp_path: Path) -> None:
    # Arrange
    _save_one_bus(gas_mw=200.0)
    workflow = _build_one_solve()

    # Act
    with pytest.raises(InvalidSolveParamsError) as refused:
        workflow.run(
            project=RUN_PROJECT,
            base=NetworkRef(project="Demo", name="one-bus"),
            kept=str(tmp_path / "kept.jsonl"),
            solve_params={tz_ps_pypsa.FRAMEWORK_NAME: {"fix_optimal_dispatch": True}},
        )

    # Assert
    assert [failure.param for failure in refused.value.failures] == [
        f"{tz_ps_pypsa.FRAMEWORK_NAME}.fix_optimal_dispatch"
    ]
    assert _list_keys_under("workflow-run") == []


def test_a_run_refuses_a_fix_in_its_solve_params_once_beside_its_other_refusals(
    tmp_path: Path,
) -> None:
    # Arrange
    _save_one_bus(gas_mw=200.0)
    workflow = _build_one_solve()

    # Act
    with pytest.raises(InvalidSolveParamsError) as refused:
        workflow.run(
            project=RUN_PROJECT,
            base=NetworkRef(project="Demo", name="one-bus"),
            kept=str(tmp_path / "kept.jsonl"),
            solve_params={
                tz_ps_pypsa.FRAMEWORK_NAME: {"fix_optimal_dispatch": "yes", "threads": 0}
            },
        )

    # Assert
    failures = refused.value.failures
    assert [failure.param for failure in failures] == [
        f"{tz_ps_pypsa.FRAMEWORK_NAME}.fix_optimal_dispatch",
        f"{tz_ps_pypsa.FRAMEWORK_NAME}.threads",
    ]
    assert "a run's may not" in failures[0].message
