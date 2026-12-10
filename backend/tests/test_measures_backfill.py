"""A version stored before its framework declared a measure gains it, worked out in a solve
process, and keeps the measures it held. One part of the scheduled job fills one version,
and the walk reaches every version, so a version an import authored is filled as one a
solve authored is."""

from __future__ import annotations

import json
import logging
import sys
from collections.abc import Callable
from dataclasses import replace
from typing import Any

import pytest
import tz_ps_calliope
import tz_ps_pypsa
from tz_ps_datawarehouse import RunRequest, StorageConfig, build_solved_network_writer
from tz_ps_durable_runner import APPLICATION_VERSION
from tz_ps_models import (
    DerivedValue,
    JobStatus,
    MeasureFailure,
    NetworkKey,
    NetworkModel,
    NetworkRef,
    NetworkStatus,
    NewVersionTarget,
    RunValueKind,
    RunValuesQuery,
    RunValueTable,
    StoredVersionInput,
)
from tz_ps_ports import NetworkHandover, UnknownScheduledJobError
from tz_ps_runner import HandoverSpace, LocalProcessSolver, Runner, UnknownSolverError

from tests.support.waits import wait_until
from tz_ps_conductor import measures_backfill
from tz_ps_conductor.dependencies import (
    ENV_VAR,
    clear_dependencies,
    get_config,
    get_measures_retry_token,
    get_object_store,
    get_runner,
    get_series_staging_space,
    get_warehouse,
)
from tz_ps_conductor.measures_backfill import (
    MEASURES_JOB,
    MeasuresBackfill,
    build_measures_retry_token,
    list_failed_measures,
    list_missing_measures,
)
from tz_ps_conductor.network import Network
from tz_ps_conductor.project import Project

HELD = "supply"

EVERY_MEASURE = (
    "optimal_capacity",
    "installed_capacity",
    "optimal_energy_capacity",
    "installed_energy_capacity",
    "supply",
    "withdrawal",
    "capex",
    "opex",
    "start_up_opex",
    "shut_down_opex",
    "revenue",
    "congestion_rent",
    "load_weighted_price",
)


def _store(name: str) -> NetworkRef:
    network = Network(framework=tz_ps_pypsa.FRAMEWORK_NAME, name=name)
    network.add_component("Bus", "zone_1")
    network.add_component("Load", "load_1", bus="zone_1", p_set=500)
    network.add_component("Generator", "gen_1", bus="zone_1", p_nom=2000, marginal_cost=10)
    model: NetworkModel = network.model.model_copy(deep=True)
    model.project_name = "acme"
    version = get_warehouse().networks.add(model, "create network")
    return NetworkRef(project="acme", name=name, version_id=version.version_id)


def _solve(runner: Runner, network: NetworkRef) -> str:
    run_id = runner.solve(
        RunRequest(
            method="optimize", input=StoredVersionInput(network=network), target=NewVersionTarget()
        )
    )
    wait_until(lambda: runner.find_outcome(run_id) is not None, "the solve's outcome")
    assert runner.get_status(run_id) is JobStatus.SUCCEEDED, runner.find_outcome(run_id)
    return run_id


def _list_measures(runner: Runner, run_id: str) -> list[str]:
    key, version = runner.get_authored_version(run_id)
    return [
        held.name
        for held in runner.networks.list_run_value_names(key, version_id=version)
        if held.kind is RunValueKind.MEASURE
    ]


def _read(runner: Runner, run_id: str, name: str) -> RunValueTable:
    return runner.read_run_values(
        run_id, RunValuesQuery(names=frozenset({name}), is_over_time=True)
    )


@pytest.fixture
def runner() -> Runner:
    Project.build_factory(get_warehouse(), get_series_staging_space()).create("acme")
    return get_runner()


def _build_backfill(runner: Runner, retry_token: str) -> MeasuresBackfill:
    handovers = HandoverSpace(
        get_object_store(), build_solved_network_writer(get_config(StorageConfig))
    )
    return MeasuresBackfill(get_warehouse(), runner.solvers, handovers, retry_token)


@pytest.fixture
def backfill(runner: Runner) -> MeasuresBackfill:
    return _build_backfill(runner, get_measures_retry_token())


def _run_the_job(backfill: MeasuresBackfill) -> None:
    """Every part of one firing, as the engine runs them."""
    while backfill.run_scheduled_job(MEASURES_JOB.name):
        pass


def _find_network_missing_measures(backfill: MeasuresBackfill) -> str | None:
    found = backfill.find_next_version_missing_measures()
    return None if found is None else found.key.name


@pytest.fixture
def old_run(runner: Runner, monkeypatch: pytest.MonkeyPatch) -> str:
    """A run of the network ``old`` whose solve wrote no run values, as every solve did
    before measures."""
    build_output_handover = HandoverSpace.build_output_handover

    def build_without_run_values(
        space: HandoverSpace, job_id: str, attempt: int
    ) -> NetworkHandover:
        record = build_output_handover(space, job_id, attempt).as_record()
        return space.build_handover_from_record(record.model_copy(update={"run_values": None}))

    with monkeypatch.context() as patched:
        patched.setattr(HandoverSpace, "build_output_handover", build_without_run_values)
        return _solve(runner, _store("old"))


@pytest.fixture
def run_holding_one_measure(
    backfill: MeasuresBackfill, old_run: str, monkeypatch: pytest.MonkeyPatch
) -> str:
    """The old run once a backfill gave it the one measure PyPSA then declared. Only this
    process reads the patched declarations; the solve process works out what it is asked."""
    with monkeypatch.context() as patched:
        held = tuple(
            measure for measure in tz_ps_pypsa.PyPSAFramework().measures if measure.name == HELD
        )
        patched.setattr(tz_ps_pypsa.PyPSAFramework, "measures", property(lambda _: held))
        _run_the_job(backfill)
    return old_run


FAILURE = "RuntimeError: the solve process ran out of memory"


@pytest.fixture
def failed_run(backfill: MeasuresBackfill, old_run: str, monkeypatch: pytest.MonkeyPatch) -> str:
    """The old run once a backfill could not work out its measures."""

    _fail_backfill(backfill, monkeypatch)
    return old_run


def _fail_backfill(backfill: MeasuresBackfill, monkeypatch: pytest.MonkeyPatch) -> None:
    def fail(solver: LocalProcessSolver, request: object) -> None:
        raise RuntimeError("the solve process ran out of memory")

    with monkeypatch.context() as patched:
        patched.setattr(LocalProcessSolver, "write_measures", fail)
        _run_the_job(backfill)


def _save_derived_values(name: str, statistic: str = "total") -> None:
    project = Project.build_factory(get_warehouse(), get_series_staging_space()).get("acme")
    project.update_derived_values(
        name, [DerivedValue(name=statistic, expression="sum(Generator.p)")], title="a statistic"
    )


def _save_during_the_first_run_values_read(runner: Runner, monkeypatch: pytest.MonkeyPatch) -> None:
    networks_type = type(runner.networks)
    list_run_value_names = networks_type.list_run_value_names
    saved: list[bool] = []

    def save_then_list(self: Any, *args: Any, **kwargs: Any) -> Any:
        if not saved:
            saved.append(True)
            _save_derived_values("old", statistic="moved")
        return list_run_value_names(self, *args, **kwargs)

    monkeypatch.setattr(networks_type, "list_run_value_names", save_then_list)


def _list_stored_measures(runner: Runner, name: str) -> set[str]:
    key = NetworkKey(project="acme", name=name)
    return {
        held.name
        for held in runner.networks.list_run_value_names(key)
        if held.kind is RunValueKind.MEASURE
    }


def _declare_with_one_reworded(monkeypatch: pytest.MonkeyPatch) -> None:
    declared = tz_ps_pypsa.PyPSAFramework().measures
    reworded = (
        replace(declared[0], description=f"{declared[0].description} Reworded."),
        *declared[1:],
    )
    monkeypatch.setattr(tz_ps_pypsa.PyPSAFramework, "measures", property(lambda _: reworded))


def test_the_backfill_works_out_measures_in_a_solve_process(runner: Runner) -> None:
    assert isinstance(runner.solvers.get_solver(tz_ps_pypsa.FRAMEWORK_NAME), LocalProcessSolver)


IMPORTED = "imported"


@pytest.fixture
def imported_version(runner: Runner, old_run: str) -> str:
    """A version that holds results and has no run, as an import of a solved network file
    writes. It carries the results the run of ``old`` produced, under a network of its own
    that no run ever touched."""
    key, version = runner.get_authored_version(old_run)
    project = Project.build_factory(get_warehouse(), get_series_staging_space()).get("acme")
    solved = project.get_network(key.name, version_id=version)
    solved.name = IMPORTED
    project.add_imported_network(solved, title="a solved network read from a file", import_id="i-1")
    return IMPORTED


def test_an_imported_version_has_results_and_no_run(imported_version: str) -> None:
    record = get_warehouse().networks.get_record(NetworkKey(project="acme", name=imported_version))

    assert record.version.status is NetworkStatus.SUCCEEDED
    assert record.version.authoring_run_id is None


def test_a_version_that_holds_results_and_has_no_run_gains_its_measures(
    runner: Runner, backfill: MeasuresBackfill, imported_version: str
) -> None:
    """The walk reaches a version no run authored, which the job then fills."""
    # Act
    _run_the_job(backfill)

    # Assert
    assert _list_stored_measures(runner, imported_version) == set(EVERY_MEASURE)


def test_one_part_fills_one_version(
    runner: Runner, backfill: MeasuresBackfill, imported_version: str
) -> None:
    """A part is bounded by one version, so the other one waits for the next part."""
    # Act
    answered = backfill.run_scheduled_job(MEASURES_JOB.name)

    # Assert
    assert answered is True
    filled = [name for name in ("old", imported_version) if _list_stored_measures(runner, name)]
    assert len(filled) == 1


def _list_filled(runner: Runner, imported_version: str) -> list[str]:
    return [name for name in ("old", imported_version) if _list_stored_measures(runner, name)]


def test_a_firing_stops_once_its_time_budget_is_spent(
    runner: Runner,
    backfill: MeasuresBackfill,
    imported_version: str,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Both versions lack measures, and a firing with time left fills both."""
    # Arrange
    monkeypatch.setattr(measures_backfill, "FIRING_SECONDS", 0.0)

    # Act
    _run_the_job(backfill)

    # Assert
    assert len(_list_filled(runner, imported_version)) == 1


def test_the_firing_after_a_spent_one_fills_what_is_left(
    runner: Runner,
    backfill: MeasuresBackfill,
    imported_version: str,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    # Arrange
    monkeypatch.setattr(measures_backfill, "FIRING_SECONDS", 0.0)
    _run_the_job(backfill)

    # Act
    _run_the_job(backfill)

    # Assert
    assert len(_list_filled(runner, imported_version)) == 2


def test_a_firing_that_runs_every_part_it_may_leaves_the_next_firing_a_window(
    runner: Runner,
    backfill: MeasuresBackfill,
    imported_version: str,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """No part of a firing that reaches the runner's part limit answers False, so the window
    would stay open and the next firing would spend its first part closing it."""
    # Arrange
    monkeypatch.setattr(measures_backfill, "MAX_PARTS_PER_FIRING", 1)
    monkeypatch.setattr(measures_backfill, "FIRING_SECONDS", 0.0)
    assert backfill.run_scheduled_job(MEASURES_JOB.name) is True

    # Act
    second = backfill.run_scheduled_job(MEASURES_JOB.name)

    # Assert
    assert second is True
    assert len(_list_filled(runner, imported_version)) == 2


def test_a_firing_whose_part_raised_is_cleared_for_the_next_firing(
    runner: Runner,
    backfill: MeasuresBackfill,
    imported_version: str,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """The window would otherwise stay open, and the next firing would find it spent and
    answer False, losing its five minutes. The second job answers the sibling job's shape."""
    # Arrange
    monkeypatch.setattr(measures_backfill, "FIRING_SECONDS", 0.0)

    def fail(self: MeasuresBackfill) -> object:
        raise RuntimeError("the walk failed")

    monkeypatch.setattr(MeasuresBackfill, "find_next_version_missing_measures", fail)
    with pytest.raises(RuntimeError):
        backfill.run_scheduled_job(MEASURES_JOB.name)
    monkeypatch.undo()
    monkeypatch.setattr(measures_backfill, "FIRING_SECONDS", 0.0)

    # Act, Assert
    assert backfill.run_scheduled_job(MEASURES_JOB.name) is True


def test_a_part_of_an_unknown_name_is_refused(backfill: MeasuresBackfill) -> None:
    with pytest.raises(UnknownScheduledJobError):
        backfill.run_scheduled_job("no-such-job")


def test_a_version_holding_no_measures_gains_every_one(
    runner: Runner, backfill: MeasuresBackfill, old_run: str
) -> None:
    _run_the_job(backfill)

    assert set(_list_measures(runner, old_run)) == set(EVERY_MEASURE)


def test_an_old_version_gains_the_missing_measures_and_keeps_the_one_it_had(
    runner: Runner, backfill: MeasuresBackfill, run_holding_one_measure: str
) -> None:
    # Arrange
    assert _list_measures(runner, run_holding_one_measure) == [HELD]
    held = _read(runner, run_holding_one_measure, HELD)

    # Act
    _run_the_job(backfill)

    # Assert
    assert set(_list_measures(runner, run_holding_one_measure)) == set(EVERY_MEASURE)
    assert _read(runner, run_holding_one_measure, HELD) == held
    assert _read(runner, run_holding_one_measure, "revenue").groups


@pytest.mark.usefixtures("unversioned")
def test_a_version_whose_values_a_save_kept_still_gains_its_missing_measures(
    runner: Runner, backfill: MeasuresBackfill, run_holding_one_measure: str
) -> None:
    # Arrange
    _save_derived_values("old")

    # Act
    found = _find_network_missing_measures(backfill)
    _run_the_job(backfill)

    # Assert
    assert found == "old"
    assert _list_stored_measures(runner, "old") == set(EVERY_MEASURE)


@pytest.mark.usefixtures("unversioned")
def test_a_save_that_keeps_the_values_while_measures_are_worked_out_still_gets_them(
    runner: Runner,
    backfill: MeasuresBackfill,
    run_holding_one_measure: str,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    # Arrange
    write_measures = LocalProcessSolver.write_measures
    saved: list[bool] = []

    def write_then_save_once(solver: LocalProcessSolver, request: Any) -> None:
        write_measures(solver, request)
        if not saved:
            saved.append(True)
            _save_derived_values("old")

    monkeypatch.setattr(LocalProcessSolver, "write_measures", write_then_save_once)

    # Act
    _run_the_job(backfill)

    # Assert
    assert saved
    assert _list_stored_measures(runner, "old") == set(EVERY_MEASURE)


@pytest.fixture
def version_moved_during_its_lookup(
    runner: Runner, run_holding_one_measure: str, monkeypatch: pytest.MonkeyPatch
) -> str:
    _save_derived_values("old")
    _save_during_the_first_run_values_read(runner, monkeypatch)
    return run_holding_one_measure


def _list_statistics(runner: Runner) -> list[str]:
    record = runner.networks.get_record(NetworkKey(project="acme", name="old"))
    return [held.name for held in record.derived_values]


@pytest.mark.usefixtures("unversioned")
def test_a_save_during_a_versions_lookup_still_finds_the_version_missing_measures(
    runner: Runner, backfill: MeasuresBackfill, version_moved_during_its_lookup: str
) -> None:
    found = _find_network_missing_measures(backfill)

    assert _list_statistics(runner) == ["moved"]
    assert found == "old"


@pytest.mark.usefixtures("unversioned")
def test_a_save_during_a_versions_lookup_still_lands_its_measures(
    runner: Runner, backfill: MeasuresBackfill, version_moved_during_its_lookup: str
) -> None:
    _run_the_job(backfill)

    assert _list_statistics(runner) == ["moved"]
    assert _list_stored_measures(runner, "old") == set(EVERY_MEASURE)


def test_a_part_answers_false_where_no_version_lacks_a_measure(
    runner: Runner, backfill: MeasuresBackfill
) -> None:
    _solve(runner, _store("new"))

    assert backfill.run_scheduled_job(MEASURES_JOB.name) is False


def test_a_network_whose_versions_hold_no_results_gains_no_measure(
    runner: Runner, backfill: MeasuresBackfill
) -> None:
    # Arrange
    _store("unsolved")
    key = NetworkKey(project="acme", name="unsolved")
    statuses = [version.status for version in runner.networks.list_versions(key)]
    assert statuses and set(statuses) == {NetworkStatus.NOT_RUN}

    # Act
    answered = backfill.run_scheduled_job(MEASURES_JOB.name)

    # Assert
    assert answered is False
    assert _find_network_missing_measures(backfill) is None


def test_only_a_version_missing_a_measure_is_found(
    runner: Runner, backfill: MeasuresBackfill, old_run: str
) -> None:
    _solve(runner, _store("new"))

    assert _find_network_missing_measures(backfill) == "old"


def test_a_network_that_cannot_be_reached_leaves_the_part_whole(
    runner: Runner, backfill: MeasuresBackfill, old_run: str, monkeypatch: pytest.MonkeyPatch
) -> None:
    def refuse(networks: Any, key: NetworkKey, **kwargs: Any) -> Any:
        raise RuntimeError("the warehouse cannot be reached")

    monkeypatch.setattr(type(runner.networks), "list_versions", refuse)

    assert backfill.run_scheduled_job(MEASURES_JOB.name) is False


def _delete_the_network(name: str) -> None:
    get_warehouse().networks.delete(NetworkKey(project="acme", name=name))


def _replace_the_network(name: str) -> None:
    """The network stays and the version the walk found goes, as a delete and a new
    network of the same name leave it."""
    _delete_the_network(name)
    _store(name)


def _act_once_after_the_walk_reads_a_version(
    runner: Runner, monkeypatch: pytest.MonkeyPatch, act: Callable[[], None]
) -> None:
    """``act`` runs after the walk's last read of the first version it reads, so the walk
    answers that version and the part then works on what ``act`` left."""
    networks_type = type(runner.networks)
    list_measure_failures = networks_type.list_measure_failures
    acted: list[bool] = []

    def list_then_act(self: Any, *args: Any, **kwargs: Any) -> Any:
        answered = list_measure_failures(self, *args, **kwargs)
        if not acted:
            acted.append(True)
            act()
        return answered

    monkeypatch.setattr(networks_type, "list_measure_failures", list_then_act)


def _record_the_started_processes(monkeypatch: pytest.MonkeyPatch) -> list[str]:
    started: list[str] = []

    def record(solver: LocalProcessSolver, request: Any) -> None:
        started.append(request.work_id)

    monkeypatch.setattr(LocalProcessSolver, "write_measures", record)
    return started


def _list_skips(caplog: pytest.LogCaptureFixture) -> list[tuple[int, str]]:
    return [
        (record.levelno, record.getMessage())
        for record in caplog.records
        if "starts no process" in record.getMessage()
    ]


def test_a_part_whose_network_a_delete_removed_starts_no_process(
    runner: Runner,
    backfill: MeasuresBackfill,
    old_run: str,
    monkeypatch: pytest.MonkeyPatch,
    caplog: pytest.LogCaptureFixture,
) -> None:
    """A delete between the walk's read and the part leaves the part nothing to work on."""
    # Arrange
    _, version = runner.get_authored_version(old_run)
    started = _record_the_started_processes(monkeypatch)
    _act_once_after_the_walk_reads_a_version(
        runner, monkeypatch, lambda: _delete_the_network("old")
    )

    # Act
    with caplog.at_level(logging.INFO, logger="tz_ps_conductor.measures_backfill"):
        answered = backfill.run_scheduled_job(MEASURES_JOB.name)

    # Assert
    assert started == []
    assert _list_skips(caplog) == [
        (logging.INFO, f"version {version} of network 'old' is gone; the part starts no process")
    ]
    assert answered is True


def test_a_part_whose_version_a_delete_removed_starts_no_process(
    runner: Runner,
    backfill: MeasuresBackfill,
    old_run: str,
    monkeypatch: pytest.MonkeyPatch,
    caplog: pytest.LogCaptureFixture,
) -> None:
    """The network is still there and the version the walk found is not."""
    # Arrange
    key, version = runner.get_authored_version(old_run)
    started = _record_the_started_processes(monkeypatch)
    _act_once_after_the_walk_reads_a_version(
        runner, monkeypatch, lambda: _replace_the_network("old")
    )

    # Act
    with caplog.at_level(logging.INFO, logger="tz_ps_conductor.measures_backfill"):
        answered = backfill.run_scheduled_job(MEASURES_JOB.name)

    # Assert
    assert runner.networks.exists(key)
    assert started == []
    assert _list_skips(caplog) == [
        (logging.INFO, f"version {version} of network 'old' is gone; the part starts no process")
    ]
    assert answered is True


def test_a_version_whose_measures_could_not_be_worked_out_records_why_for_each(
    runner: Runner, failed_run: str
) -> None:
    key, version = runner.get_authored_version(failed_run)

    failed = list_failed_measures(
        runner.networks, key, version, runner.solvers, retry_token=get_measures_retry_token()
    )

    assert [(failure.measure, failure.reason) for failure in failed] == [
        (measure, FAILURE) for measure in sorted(EVERY_MEASURE)
    ]


_TINY_MEASURES_LIMIT_BYTES = 4 * 1024**2
"""Below what any measures process of this suite can work in, and well above the four
bytes the config accepts, so the process is stopped and nothing else is."""


@pytest.fixture
def tiny_measures_limit(
    monkeypatch: pytest.MonkeyPatch, default_storage: dict[str, object]
) -> None:
    """Request it before the runner, which reads the config once."""
    sections: dict[str, object] = {
        "compute": {"measures_memory_limit_bytes": _TINY_MEASURES_LIMIT_BYTES}
    }
    if default_storage:
        sections["storage"] = default_storage
    monkeypatch.setenv(ENV_VAR, json.dumps(sections))
    clear_dependencies()


@pytest.mark.skipif(sys.platform == "win32", reason="Windows counts committed memory")
def test_a_version_whose_measures_do_not_fit_the_limit_records_each_as_failed(
    tiny_measures_limit: None,
    runner: Runner,
    backfill: MeasuresBackfill,
    old_run: str,
) -> None:
    """The solve of ``old_run`` ran under the solve limit and succeeded, so only the
    measures limit can stop the job that follows it."""
    # Act
    _run_the_job(backfill)

    # Assert
    key, version = runner.get_authored_version(old_run)
    failed = list_failed_measures(
        runner.networks, key, version, runner.solvers, retry_token=get_measures_retry_token()
    )
    assert [failure.measure for failure in failed] == sorted(EVERY_MEASURE)
    assert failed[0].reason == "SolveError: the measures job went over its memory limit of 4.0 MiB"


def test_a_version_whose_failure_is_recorded_is_not_found_again(
    runner: Runner, backfill: MeasuresBackfill, failed_run: str
) -> None:
    key, version = runner.get_authored_version(failed_run)

    found = _find_network_missing_measures(backfill)

    assert found is None
    assert (
        list_missing_measures(
            runner.networks, key, version, runner.solvers, retry_token=get_measures_retry_token()
        )
        == []
    )


def test_a_new_measures_revision_of_the_solver_retries_a_recorded_failure(
    runner: Runner, backfill: MeasuresBackfill, failed_run: str, monkeypatch: pytest.MonkeyPatch
) -> None:
    # Arrange
    monkeypatch.setattr(LocalProcessSolver, "measures_revision", property(lambda _: "next"))
    key, version = runner.get_authored_version(failed_run)

    # Act
    found = _find_network_missing_measures(backfill)
    _run_the_job(backfill)

    # Assert
    assert found == "old"
    assert _list_stored_measures(runner, "old") == set(EVERY_MEASURE)
    assert (
        list_failed_measures(
            runner.networks, key, version, runner.solvers, retry_token=get_measures_retry_token()
        )
        == []
    )


def test_a_change_to_the_declared_measures_retries_a_recorded_failure(
    runner: Runner, backfill: MeasuresBackfill, failed_run: str, monkeypatch: pytest.MonkeyPatch
) -> None:
    # Arrange
    _declare_with_one_reworded(monkeypatch)
    key, version = runner.get_authored_version(failed_run)

    # Act
    found = _find_network_missing_measures(backfill)
    failed = list_failed_measures(
        runner.networks, key, version, runner.solvers, retry_token=get_measures_retry_token()
    )

    # Assert
    assert found == "old"
    assert failed == []


def test_a_failure_recorded_before_a_restart_is_retried(runner: Runner, failed_run: str) -> None:
    """A restart builds a retry token of its own, which no recorded failure carries."""
    # Arrange
    key, version = runner.get_authored_version(failed_run)
    restarted_token = build_measures_retry_token()
    restarted = _build_backfill(runner, restarted_token)

    # Act
    found = _find_network_missing_measures(restarted)

    # Assert
    assert found == "old"
    assert (
        list_failed_measures(
            runner.networks, key, version, runner.solvers, retry_token=restarted_token
        )
        == []
    )
    assert list_missing_measures(
        runner.networks, key, version, runner.solvers, retry_token=restarted_token
    ) == list(EVERY_MEASURE)


def test_the_failure_a_retry_after_a_restart_records_is_not_retried_again(
    runner: Runner, failed_run: str, monkeypatch: pytest.MonkeyPatch
) -> None:
    """One restart buys one attempt: the retry records its failure under the restarted
    process's own token, so the next part of that process leaves the version out."""
    # Arrange
    key, version = runner.get_authored_version(failed_run)
    restarted_token = build_measures_retry_token()
    restarted = _build_backfill(runner, restarted_token)

    # Act
    _fail_backfill(restarted, monkeypatch)

    # Assert
    assert _find_network_missing_measures(restarted) is None
    failed = list_failed_measures(
        runner.networks, key, version, runner.solvers, retry_token=restarted_token
    )
    assert [failure.measure for failure in failed] == sorted(EVERY_MEASURE)


def test_a_restart_works_out_no_measure_the_version_already_holds(
    runner: Runner, backfill: MeasuresBackfill, old_run: str
) -> None:
    """The token reaches the recorded failures alone, so a restart adds no part for a
    version whose measures a backfill wrote."""
    # Arrange
    _run_the_job(backfill)
    restarted = _build_backfill(runner, build_measures_retry_token())

    # Act
    found = _find_network_missing_measures(restarted)

    # Assert
    assert found is None
    assert _list_stored_measures(runner, "old") == set(EVERY_MEASURE)


def test_a_failure_recorded_under_the_application_version_is_retried_once(
    runner: Runner, backfill: MeasuresBackfill, old_run: str, monkeypatch: pytest.MonkeyPatch
) -> None:
    # Arrange
    key, version = runner.get_authored_version(old_run)
    runner.networks.record_measure_failures(
        key,
        [MeasureFailure(measure, FAILURE, APPLICATION_VERSION) for measure in EVERY_MEASURE],
        version_id=version,
    )
    found_before_the_retry = _find_network_missing_measures(backfill)

    # Act
    _fail_backfill(backfill, monkeypatch)

    # Assert
    assert found_before_the_retry == "old"
    assert _find_network_missing_measures(backfill) is None


def test_a_solver_giving_no_measures_revision_leaves_every_version_out(
    runner: Runner, backfill: MeasuresBackfill, old_run: str, monkeypatch: pytest.MonkeyPatch
) -> None:
    # Arrange
    monkeypatch.setattr(LocalProcessSolver, "measures_revision", property(lambda _: ""))
    key, version = runner.get_authored_version(old_run)

    # Act
    found = _find_network_missing_measures(backfill)

    # Assert
    assert found is None
    assert (
        list_missing_measures(
            runner.networks, key, version, runner.solvers, retry_token=get_measures_retry_token()
        )
        == []
    )


CALLIOPE_MEASURES = ("optimal_capacity", "supply", "withdrawal", "capex", "opex")


def _store_calliope(name: str) -> NetworkRef:
    network = Network(framework=tz_ps_calliope.FRAMEWORK_NAME, name=name)
    network.set_timesteps([f"2005-01-01 0{hour}:00:00" for hour in range(2)])
    network.add_component("Global", "global", objective="min_cost_optimisation")
    network.add_component("Node", "region1")
    network.add_component(
        "Tech",
        "ccgt",
        base_tech="supply",
        lifetime=25.0,
        flow_cap_max=1000.0,
        **{
            "carrier_out[carriers=power]": True,
            "cost_flow_cap[costs=monetary]": 10.0,
            "cost_interest_rate[costs=monetary]": 0.1,
        },
    )
    network.add_component("TechNode", "ccgt@region1", tech="ccgt", node="region1")
    network.add_component(
        "Tech", "demand_power", base_tech="demand", **{"carrier_in[carriers=power]": True}
    )
    network.add_component(
        "TechNode",
        "demand_power@region1",
        tech="demand_power",
        node="region1",
        sink_use_equals=[100.0, 80.0],
    )
    model: NetworkModel = network.model.model_copy(deep=True)
    model.project_name = "acme"
    version = get_warehouse().networks.add(model, "create network")
    return NetworkRef(project="acme", name=name, version_id=version.version_id)


@pytest.mark.calliope
def test_a_framework_whose_solver_is_installed_misses_each_measure_it_declares(
    runner: Runner,
) -> None:
    # Arrange
    stored = _store_calliope("calliope")
    key = NetworkKey(project=stored.project, name=stored.name)
    assert stored.version_id is not None

    # Act
    missing = list_missing_measures(
        runner.networks,
        key,
        stored.version_id,
        runner.solvers,
        retry_token=get_measures_retry_token(),
    )

    # Assert
    assert set(missing) == set(CALLIOPE_MEASURES)


def test_a_framework_whose_solver_is_not_installed_misses_no_measure(
    runner: Runner, monkeypatch: pytest.MonkeyPatch
) -> None:
    # Arrange
    stored = _store_calliope("calliope")
    key = NetworkKey(project=stored.project, name=stored.name)
    assert stored.version_id is not None

    def get_solver(framework: str) -> Any:
        raise UnknownSolverError(framework, [])

    monkeypatch.setattr(runner.solvers, "get_solver", get_solver)

    # Act
    missing = list_missing_measures(
        runner.networks,
        key,
        stored.version_id,
        runner.solvers,
        retry_token=get_measures_retry_token(),
    )

    # Assert
    assert missing == []


@pytest.mark.calliope
def test_an_old_calliope_version_gains_every_measure_calliope_provides(
    runner: Runner, backfill: MeasuresBackfill, monkeypatch: pytest.MonkeyPatch
) -> None:
    # Arrange
    build_output_handover = HandoverSpace.build_output_handover

    def build_without_run_values(
        space: HandoverSpace, job_id: str, attempt: int
    ) -> NetworkHandover:
        record = build_output_handover(space, job_id, attempt).as_record()
        return space.build_handover_from_record(record.model_copy(update={"run_values": None}))

    with monkeypatch.context() as patched:
        patched.setattr(HandoverSpace, "build_output_handover", build_without_run_values)
        old_run = _solve(runner, _store_calliope("old_calliope"))

    # Act
    _run_the_job(backfill)

    # Assert
    assert set(_list_measures(runner, old_run)) == set(CALLIOPE_MEASURES)
    supply = _read(runner, old_run, "supply")
    assert [group.total for group in supply.groups] == [pytest.approx(180.0)]
