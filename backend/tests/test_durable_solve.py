"""Drives build_runner() rather than the process-wide runner, so the durable DBOS
singleton never leaks into the rest of the suite.
"""

from __future__ import annotations

import json
import time
from collections.abc import Callable, Iterator
from pathlib import Path

import pytest
import tz_ps_pypsa
from tz_ps_datawarehouse import StorageConfig
from tz_ps_datawarehouse.adapters.outbound.sqlite_run_store import SqliteRunStore
from tz_ps_durable_runner import republish_failed_stores
from tz_ps_models import (
    ComponentKey,
    FailureReason,
    JobStatus,
    NetworkModel,
    NetworkRef,
    RunId,
    RunResult,
)
from tz_ps_runner import Runner

from tz_ps_composer.dependencies import (
    ENV_VAR,
    build_runner,
    get_runner,
    get_warehouse,
    reset_dependencies,
    stop_runner,
)
from tz_ps_composer.network import Network
from tz_ps_composer.project import Project

_SOLVE_TIMEOUT_SECONDS = 30.0


def _run_store(root: Path) -> SqliteRunStore:
    """The durable store, which is what a re-publish reads job outcomes from."""
    return SqliteRunStore(StorageConfig(root_path=str(root)).jobs_url())


@pytest.fixture
def durable_runner(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Iterator[Runner]:
    _configure_storage(monkeypatch, tmp_path)

    yield build_runner()

    stop_runner()


def _configure_storage(monkeypatch: pytest.MonkeyPatch, tmp_path: Path) -> None:
    """Config is read once and cached, so point the env var then drop the cache."""
    monkeypatch.setenv(
        ENV_VAR,
        json.dumps(
            {
                "storage": {"root_path": str(tmp_path)},
                # A publish that fails waits five seconds and then fifteen by default,
                # which is right for a full disk and far too long for a test.
                "durable": {"storage_backoff_seconds": 0.01, "storage_backoff_rate": 1.0},
            }
        ),
    )
    reset_dependencies()


@pytest.fixture
def dispatch_model() -> NetworkModel:
    """A bare model, not a ``Network``: the durable path is driven through the Runner
    rather than through Network's ambient one."""
    network = Network(framework=tz_ps_pypsa.FRAMEWORK_NAME, name="example-1")
    network.add("Bus", "zone_1")
    network.add("Load", "load_1", bus="zone_1", p_set=500)
    network.add("Generator", "gen_1", bus="zone_1", p_nom=2000, marginal_cost=10)
    return NetworkModel.model_validate(network.model_dump())


def _wait_until(predicate: Callable[[], bool]) -> None:
    deadline = time.monotonic() + _SOLVE_TIMEOUT_SECONDS
    while time.monotonic() < deadline:
        if predicate():
            return
        time.sleep(0.01)
    raise AssertionError("condition not met within timeout")


@pytest.fixture()
def stored_dispatch(dispatch_model: NetworkModel) -> NetworkRef:
    """A run reads a stored version and writes another, so the results of a solve are
    only readable when the network it solved is in the warehouse."""
    warehouse = get_warehouse()
    projects = Project.using(warehouse)
    projects.create("acme")
    filed = dispatch_model.model_copy(deep=True)
    filed.project_name = "acme"
    version = warehouse.projects.add_network(filed, title="create network")
    return NetworkRef(project="acme", name=filed.name, version_id=version.version_id)


def test_a_durable_solve_succeeds(
    durable_runner: Runner, dispatch_model: NetworkModel, stored_dispatch: NetworkRef
) -> None:
    run_id = durable_runner.solve(stored_dispatch, {})

    _wait_until(lambda: durable_runner.outcome(run_id) is not None)

    assert durable_runner.status(run_id) is JobStatus.SUCCEEDED, durable_runner.outcome(run_id)
    result = durable_runner.result(run_id)
    assert isinstance(result, RunResult)
    dispatch = result.result_parameters[ComponentKey(name="gen_1", component_type="Generator")]
    assert [float(value) for value in dispatch[0].values] == pytest.approx([500.0])


def test_the_run_record_outlives_the_runner(
    durable_runner: Runner, stored_dispatch: NetworkRef, tmp_path: Path
) -> None:
    run_id = durable_runner.solve(stored_dispatch, {})
    _wait_until(lambda: durable_runner.outcome(run_id) is not None)

    # A store opened fresh against the same file is what a restarted process sees.
    reopened = SqliteRunStore(StorageConfig(root_path=str(tmp_path)).jobs_url())

    assert reopened.get(run_id).finished_at is not None


@pytest.fixture
def stored_time_resolved(dispatch_model: NetworkModel) -> NetworkRef:
    """The same network over three snapshots, with a load that varies across them."""
    warehouse = get_warehouse()
    Project.using(warehouse).create("acme")
    filed = dispatch_model.model_copy(deep=True)
    filed.project_name = "acme"
    filed.timesteps = ("2024-01-01", "2024-01-02", "2024-01-03")
    load = filed.get(ComponentKey(name="load_1", component_type="Load"))
    assert load is not None
    load.p_set = (100.0, 200.0, 150.0)
    version = warehouse.projects.add_network(filed, title="create network")
    return NetworkRef(project="acme", name=filed.name, version_id=version.version_id)


def test_a_time_resolved_solve_reads_back_one_value_per_snapshot(
    durable_runner: Runner, stored_time_resolved: NetworkRef
) -> None:
    """End to end: the solver writes the dispatch to parquet, the warehouse copies it
    into the version, and reading the run gives the numbers pypsa produced."""
    run_id = durable_runner.solve(stored_time_resolved, {})

    _wait_until(lambda: durable_runner.outcome(run_id) is not None)

    assert durable_runner.status(run_id) is JobStatus.SUCCEEDED, durable_runner.outcome(run_id)
    result = durable_runner.result(run_id)
    dispatch = result.result_parameters[ComponentKey(name="gen_1", component_type="Generator")]
    by_attribute = {each.attribute: each.values for each in dispatch}
    assert [float(value) for value in by_attribute["p"]] == pytest.approx([100.0, 200.0, 150.0])
    assert result.timesteps == ("2024-01-01", "2024-01-02", "2024-01-03")


def test_the_solve_ran_through_the_durable_executor(durable_runner: Runner) -> None:
    from tz_ps_durable_runner import DbosExecutor

    assert isinstance(durable_runner.executor, DbosExecutor)


def test_stop_runner_releases_the_durable_runtime(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    _configure_storage(monkeypatch, tmp_path)
    get_runner()

    stop_runner()
    try:
        # DBOS may be constructed only once per process, so building a second runner
        # only works if the first one's runtime was genuinely destroyed.
        assert isinstance(get_runner(), Runner)
    finally:
        stop_runner()


def test_there_is_no_non_durable_wiring(monkeypatch: pytest.MonkeyPatch, tmp_path: Path) -> None:
    _configure_storage(monkeypatch, tmp_path)

    # Where jobs live is a separate decision from how they run, and neither is optional.
    from tz_ps_durable_runner import DbosExecutor

    runner = build_runner()
    try:
        assert isinstance(runner.runs, SqliteRunStore)
        assert isinstance(runner.executor, DbosExecutor)
    finally:
        stop_runner()


class TestAFailedPublishCanBeRepublished:
    """The parquet a solve wrote is a durable checkpoint: once the reason the storage
    failed is fixed, the work is published rather than solved again."""

    def _refusing_warehouse(self, runner: Runner) -> Callable[[], None]:
        """Make every publish fail, and hand back the way to stop it failing."""
        real = runner.networks

        class _Refusing:
            def __getattr__(self, name: str) -> object:
                return getattr(real, name)

            def add_run_version(self, solved: object) -> object:
                raise OSError("no space left on device")

        runner.worker._networks = _Refusing()  # type: ignore[assignment]
        return lambda: setattr(runner.worker, "_networks", real)

    def _failed_run(self, runner: Runner, network: NetworkRef) -> RunId:
        stop_failing = self._refusing_warehouse(runner)
        run_id = runner.solve(network, {})
        _wait_until(lambda: runner.outcome(run_id) is not None)
        stop_failing()
        return run_id

    def test_the_run_reports_a_storage_failure(
        self, durable_runner: Runner, stored_dispatch: NetworkRef
    ) -> None:
        run_id = self._failed_run(durable_runner, stored_dispatch)

        outcome = durable_runner.outcome(run_id)
        assert outcome is not None
        assert outcome.failure_reason is FailureReason.STORAGE_ERROR

    def test_the_handover_stays_on_disk(
        self, durable_runner: Runner, stored_dispatch: NetworkRef, tmp_path: Path
    ) -> None:
        """Deleting it here would leave nothing to publish but the solve itself."""
        run_id = self._failed_run(durable_runner, stored_dispatch)

        job_id = durable_runner.latest_attempt(run_id).job_id
        assert list((tmp_path / "handover" / job_id).rglob("*.parquet"))

    @pytest.mark.xfail(
        strict=True,
        reason="a re-published run cannot record its success: RunStore.record_outcome "
        "refuses to replace the failure already on the job, and which way that should "
        "go is not decided",
    )
    def test_republishing_stores_the_results_without_solving_again(
        self, durable_runner: Runner, stored_dispatch: NetworkRef, tmp_path: Path
    ) -> None:
        run_id = self._failed_run(durable_runner, stored_dispatch)

        republished = republish_failed_stores(_run_store(tmp_path))

        assert len(republished) == 1
        _wait_until(lambda: durable_runner.get_run(run_id).output_version_id is not None)
        assert durable_runner.status(run_id) is JobStatus.SUCCEEDED

    @pytest.mark.xfail(
        strict=True,
        reason="a re-published run cannot record its success: RunStore.record_outcome "
        "refuses to replace the failure already on the job, and which way that should "
        "go is not decided",
    )
    def test_a_second_republish_asks_for_nothing(
        self, durable_runner: Runner, stored_dispatch: NetworkRef, tmp_path: Path
    ) -> None:
        """A fork makes a new workflow and the original keeps ERROR for ever, so the
        store has to be the guard or every call would repeat the same runs."""
        run_id = self._failed_run(durable_runner, stored_dispatch)
        republish_failed_stores(_run_store(tmp_path))
        _wait_until(lambda: durable_runner.get_run(run_id).output_version_id is not None)

        assert republish_failed_stores(_run_store(tmp_path)) == []
