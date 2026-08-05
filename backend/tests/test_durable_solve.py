"""The durable wiring end to end: a real solve through DBOS, recorded in SQLite.

Drives build_runner() rather than the process-wide runner, so the durable DBOS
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
from tz_ps_datawarehouse.adapters.outbound.sqlite_job_store import SqliteJobStore
from tz_ps_durable_runner import shutdown
from tz_ps_models import ComponentKey, JobStatus, NetworkModel, SolveResult
from tz_ps_runner import Runner

from tz_ps_composer.dependencies import (
    ENV_VAR,
    build_runner,
    get_runner,
    reset_dependencies,
    stop_runner,
)
from tz_ps_composer.network import Network

_SOLVE_TIMEOUT_SECONDS = 30.0


@pytest.fixture
def state_dir(tmp_path: Path) -> Path:
    return tmp_path


@pytest.fixture
def durable_runner(state_dir: Path, monkeypatch: pytest.MonkeyPatch) -> Iterator[Runner]:
    _configure_durability(monkeypatch, state_dir, enabled=True)

    yield build_runner()

    shutdown()


def _configure_durability(
    monkeypatch: pytest.MonkeyPatch, state_dir: Path, *, enabled: bool
) -> None:
    """Config is read once and cached, so point the env var then drop the cache."""
    section = json.dumps(
        {"durable": {"enabled": enabled}, "storage": {"root_path": str(state_dir)}}
    )
    monkeypatch.setenv(ENV_VAR, section)
    reset_dependencies()


@pytest.fixture
def dispatch_model() -> NetworkModel:
    """The economic-dispatch network from the e2e suite, as a bare model: the durable
    path is driven through the Runner, not through Network's ambient runner."""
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


def test_a_durable_solve_succeeds(durable_runner: Runner, dispatch_model: NetworkModel) -> None:
    job_id = durable_runner.solve(dispatch_model, {})

    _wait_until(lambda: durable_runner.outcome(job_id) is not None)

    assert durable_runner.status(job_id) is JobStatus.SUCCEEDED, durable_runner.outcome(job_id)
    result = durable_runner.result(job_id)
    assert isinstance(result, SolveResult)
    generator = result.network.get(ComponentKey(name="gen_1", component_type="Generator"))
    assert generator is not None
    assert generator.metadata["p"] == pytest.approx(500.0)


def test_the_job_record_outlives_the_runner(
    durable_runner: Runner, dispatch_model: NetworkModel, state_dir: Path
) -> None:
    job_id = durable_runner.solve(dispatch_model, {})
    _wait_until(lambda: durable_runner.outcome(job_id) is not None)

    # A store opened fresh against the same file is what a restarted process sees.
    job = SqliteJobStore(StorageConfig(root_path=str(state_dir)).jobs_url()).get(job_id)

    assert job is not None
    assert job.status is JobStatus.SUCCEEDED
    assert job.outcome is not None
    assert job.outcome.result_ref is not None


def test_the_solve_ran_through_the_durable_executor(durable_runner: Runner) -> None:
    from tz_ps_durable_runner import DbosExecutor

    assert isinstance(durable_runner.executor, DbosExecutor)


def test_stop_runner_releases_the_durable_runtime(
    monkeypatch: pytest.MonkeyPatch, state_dir: Path
) -> None:
    _configure_durability(monkeypatch, state_dir, enabled=True)
    get_runner()

    stop_runner()
    try:
        # DBOS may be constructed only once per process, so building a second runner
        # only works if the first one's runtime was genuinely destroyed.
        assert isinstance(get_runner(), Runner)
    finally:
        stop_runner()


def test_the_default_wiring_is_unchanged(monkeypatch: pytest.MonkeyPatch, state_dir: Path) -> None:
    _configure_durability(monkeypatch, state_dir, enabled=False)

    # Nothing pays for dbos unless it asks: the flag is the only switch. The store is
    # SQLite either way — where jobs live is a separate decision from how they run.
    from tz_ps_durable_runner import DbosExecutor

    runner = build_runner()
    assert isinstance(runner.jobs, SqliteJobStore)
    assert not isinstance(runner.executor, DbosExecutor)
