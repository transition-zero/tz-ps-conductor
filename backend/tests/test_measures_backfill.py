"""A version stored before its framework declared a measure gains it, worked out in a solve
process, and keeps the measures it held. The backfill walks versions, so a version an
import authored is filled as one a solve authored is."""

from __future__ import annotations

from dataclasses import replace
from typing import Any

import pytest
import tz_ps_calliope
import tz_ps_pypsa
from dbos import DBOS
from tz_ps_datawarehouse import RunRequest, StorageConfig, build_solved_network_writer
from tz_ps_durable_runner import (
    APPLICATION_VERSION,
    get_measures_backfill_result,
)
from tz_ps_durable_runner.runtime import write_missing_measures_durably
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
from tz_ps_ports import NetworkHandover
from tz_ps_runner import HandoverSpace, LocalProcessSolver, Runner, UnknownSolverError

from tests.support.waits import wait_until
from tz_ps_conductor.dependencies import (
    get_config,
    get_object_store,
    get_runner,
    get_series_staging_space,
    get_warehouse,
    stop_runner,
)
from tz_ps_conductor.measures_backfill import (
    MeasuresBackfill,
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


@pytest.fixture
def backfill(runner: Runner) -> MeasuresBackfill:
    handovers = HandoverSpace(
        get_object_store(), build_solved_network_writer(get_config(StorageConfig))
    )
    return MeasuresBackfill(get_warehouse(), runner.solvers, handovers)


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
        backfill.write_missing_measures("acme", "old")
    return old_run


FAILURE = "RuntimeError: the solve process ran out of memory"


@pytest.fixture
def failed_run(backfill: MeasuresBackfill, old_run: str, monkeypatch: pytest.MonkeyPatch) -> str:
    """The old run once a backfill could not work out its measures."""

    _fail_backfill(backfill, "old", monkeypatch)
    return old_run


def _fail_backfill(backfill: MeasuresBackfill, name: str, monkeypatch: pytest.MonkeyPatch) -> None:
    def fail(solver: LocalProcessSolver, request: object) -> None:
        raise RuntimeError("the solve process ran out of memory")

    with monkeypatch.context() as patched:
        patched.setattr(LocalProcessSolver, "write_measures", fail)
        written = backfill.write_missing_measures("acme", name)
    assert written == ("acme", name, (), FAILURE)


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
    # Act
    written = backfill.write_missing_measures("acme", imported_version)

    # Assert
    assert (set(written.measures), written.failure) == (set(EVERY_MEASURE), None)
    assert _list_stored_measures(runner, imported_version) == set(EVERY_MEASURE)


def test_a_network_whose_version_has_no_run_is_listed_as_missing_measures(
    backfill: MeasuresBackfill, imported_version: str
) -> None:
    assert ("acme", imported_version) in backfill.list_networks_missing_measures()


def test_a_version_holding_no_measures_gains_every_one(
    runner: Runner, backfill: MeasuresBackfill, old_run: str
) -> None:
    written = backfill.write_missing_measures("acme", "old")

    assert (set(written.measures), written.failure) == (set(EVERY_MEASURE), None)
    assert set(_list_measures(runner, old_run)) == set(EVERY_MEASURE)


def test_an_old_version_gains_the_missing_measures_and_keeps_the_one_it_had(
    runner: Runner, backfill: MeasuresBackfill, run_holding_one_measure: str
) -> None:
    # Arrange
    assert _list_measures(runner, run_holding_one_measure) == [HELD]
    held = _read(runner, run_holding_one_measure, HELD)

    # Act
    written = backfill.write_missing_measures("acme", "old")

    # Assert
    assert written.failure is None
    assert set(written.measures) == set(EVERY_MEASURE) - {HELD}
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
    listed = backfill.list_networks_missing_measures()
    written = backfill.write_missing_measures("acme", "old")

    # Assert
    assert listed == [("acme", "old")]
    assert (set(written.measures), written.failure) == (set(EVERY_MEASURE) - {HELD}, None)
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
    written = backfill.write_missing_measures("acme", "old")

    # Assert
    assert saved
    assert (set(written.measures), written.failure) == (set(EVERY_MEASURE) - {HELD}, None)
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
def test_a_save_during_a_versions_lookup_still_lists_the_network_as_missing_measures(
    runner: Runner, backfill: MeasuresBackfill, version_moved_during_its_lookup: str
) -> None:
    listed = backfill.list_networks_missing_measures()

    assert _list_statistics(runner) == ["moved"]
    assert listed == [("acme", "old")]


@pytest.mark.usefixtures("unversioned")
def test_a_save_during_a_versions_lookup_still_lands_its_measures(
    runner: Runner, backfill: MeasuresBackfill, version_moved_during_its_lookup: str
) -> None:
    written = backfill.write_missing_measures("acme", "old")

    assert _list_statistics(runner) == ["moved"]
    assert (set(written.measures), written.failure) == (set(EVERY_MEASURE) - {HELD}, None)
    assert _list_stored_measures(runner, "old") == set(EVERY_MEASURE)


def test_a_network_lacking_no_measure_gains_none(
    runner: Runner, backfill: MeasuresBackfill
) -> None:
    _solve(runner, _store("new"))

    written = backfill.write_missing_measures("acme", "new")

    assert (written.measures, written.failure) == ((), None)


def test_a_network_whose_versions_hold_no_results_gains_no_measure(
    runner: Runner, backfill: MeasuresBackfill
) -> None:
    # Arrange
    _store("unsolved")
    key = NetworkKey(project="acme", name="unsolved")
    statuses = [version.status for version in runner.networks.list_versions(key)]
    assert statuses and set(statuses) == {NetworkStatus.NOT_RUN}

    # Act
    written = backfill.write_missing_measures("acme", "unsolved")

    # Assert
    assert (written.measures, written.failure) == ((), None)
    assert ("acme", "unsolved") not in backfill.list_networks_missing_measures()


def test_only_the_networks_missing_a_measure_are_listed(
    runner: Runner, backfill: MeasuresBackfill, old_run: str
) -> None:
    _solve(runner, _store("new"))

    assert backfill.list_networks_missing_measures() == [("acme", "old")]


def test_a_network_that_cannot_be_reached_reports_why_rather_than_raising(
    backfill: MeasuresBackfill,
) -> None:
    written = backfill.write_missing_measures("acme", "no-such-network")

    assert written.measures == ()
    assert written.failure is not None


def test_a_version_whose_measures_could_not_be_worked_out_records_why_for_each(
    runner: Runner, failed_run: str
) -> None:
    key, version = runner.get_authored_version(failed_run)

    failed = list_failed_measures(runner.networks, key, version, runner.solvers)

    assert [(failure.measure, failure.reason) for failure in failed] == [
        (measure, FAILURE) for measure in sorted(EVERY_MEASURE)
    ]


def test_a_version_whose_failure_is_recorded_is_not_listed_again(
    runner: Runner, backfill: MeasuresBackfill, failed_run: str
) -> None:
    key, version = runner.get_authored_version(failed_run)

    listed = backfill.list_networks_missing_measures()

    assert listed == []
    assert list_missing_measures(runner.networks, key, version, runner.solvers) == []


def test_a_new_measures_revision_of_the_solver_retries_a_recorded_failure(
    runner: Runner, backfill: MeasuresBackfill, failed_run: str, monkeypatch: pytest.MonkeyPatch
) -> None:
    # Arrange
    monkeypatch.setattr(LocalProcessSolver, "measures_revision", property(lambda _: "next"))
    key, version = runner.get_authored_version(failed_run)

    # Act
    listed = backfill.list_networks_missing_measures()
    written = backfill.write_missing_measures("acme", "old")

    # Assert
    assert listed == [("acme", "old")]
    assert (set(written.measures), written.failure) == (set(EVERY_MEASURE), None)
    assert list_failed_measures(runner.networks, key, version, runner.solvers) == []


def test_a_change_to_the_declared_measures_retries_a_recorded_failure(
    runner: Runner, backfill: MeasuresBackfill, failed_run: str, monkeypatch: pytest.MonkeyPatch
) -> None:
    # Arrange
    _declare_with_one_reworded(monkeypatch)
    key, version = runner.get_authored_version(failed_run)

    # Act
    listed = backfill.list_networks_missing_measures()
    failed = list_failed_measures(runner.networks, key, version, runner.solvers)

    # Assert
    assert listed == [("acme", "old")]
    assert failed == []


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
    listed_before_the_retry = backfill.list_networks_missing_measures()

    # Act
    _fail_backfill(backfill, "old", monkeypatch)

    # Assert
    assert listed_before_the_retry == [("acme", "old")]
    assert backfill.list_networks_missing_measures() == []


def test_a_solver_giving_no_measures_revision_leaves_every_version_out(
    runner: Runner, backfill: MeasuresBackfill, old_run: str, monkeypatch: pytest.MonkeyPatch
) -> None:
    # Arrange
    monkeypatch.setattr(LocalProcessSolver, "measures_revision", property(lambda _: ""))
    key, version = runner.get_authored_version(old_run)

    # Act
    listed = backfill.list_networks_missing_measures()

    # Assert
    assert listed == []
    assert list_missing_measures(runner.networks, key, version, runner.solvers) == []


def test_starting_the_runner_queues_a_backfill_that_gives_an_old_version_its_measures(
    runner: Runner, old_run: str
) -> None:
    # Arrange
    stop_runner()

    # Act
    restarted = get_runner()

    # Assert
    queued = DBOS.list_workflows(name=write_missing_measures_durably.__qualname__, sort_desc=True)
    written = get_measures_backfill_result(queued[0].workflow_id)
    assert [(result.project, result.name) for result in written if result.measures] == [
        ("acme", "old")
    ]
    assert set(_list_measures(restarted, old_run)) == set(EVERY_MEASURE)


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
    missing = list_missing_measures(runner.networks, key, stored.version_id, runner.solvers)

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
    missing = list_missing_measures(runner.networks, key, stored.version_id, runner.solvers)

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
    written = backfill.write_missing_measures("acme", "old_calliope")

    # Assert
    assert (set(written.measures), written.failure) == (set(CALLIOPE_MEASURES), None)
    assert set(_list_measures(runner, old_run)) == set(CALLIOPE_MEASURES)
    supply = _read(runner, old_run, "supply")
    assert [group.total for group in supply.groups] == [pytest.approx(180.0)]
