from __future__ import annotations

from collections.abc import Callable, Iterator
from pathlib import Path
from typing import TYPE_CHECKING

import pytest

if TYPE_CHECKING:
    from tz_ps_datawarehouse.adapters.outbound.sqlite_job_store import SqliteJobStore
    from tz_ps_datawarehouse.adapters.outbound.sqlite_run_store import SqliteRunStore
    from tz_ps_runner import Runner, SolverRegistry

BuildDurableRunner = Callable[["SolverRegistry"], "Runner"]


@pytest.fixture(autouse=True)
def isolated_home(monkeypatch: pytest.MonkeyPatch, tmp_path: Path) -> Path:
    """Config defaults resolve through expanduser, so a test that builds the real
    dependencies without a `storage` section would otherwise read and write the
    developer's real ~/tz_ps_composer.
    """
    home = tmp_path / "home"
    home.mkdir()
    monkeypatch.setenv("HOME", str(home))
    monkeypatch.setenv("USERPROFILE", str(home))  # the Windows leg of the CI matrix
    return home


@pytest.fixture
def database_url(tmp_path: Path) -> str:
    return f"sqlite:///{tmp_path / 'jobs.sqlite'}"


@pytest.fixture
def job_store(database_url: str) -> SqliteJobStore:
    # Imported here rather than at module level: this plugin loads into every member's
    # suite, including those that do not install the sqlite extra.
    from tz_ps_datawarehouse.adapters.outbound.sqlite_job_store import SqliteJobStore

    return SqliteJobStore(database_url)


@pytest.fixture
def run_store(database_url: str) -> SqliteRunStore:
    """Runs and jobs share one database, so this is the same file as ``job_store``."""
    from tz_ps_datawarehouse.adapters.outbound.sqlite_run_store import SqliteRunStore

    return SqliteRunStore(database_url)


@pytest.fixture
def durable_state_path(tmp_path: Path) -> Path:
    return tmp_path


@pytest.fixture
def build_durable_runner(durable_state_path: Path) -> Iterator[BuildDurableRunner]:
    """Teardown is unconditional: DBOS is a process-wide singleton, so a leaked one
    breaks the next test.
    """
    # Imported inside the body, not at module scope: this module is a pytest11 plugin
    # and so loads for every suite in the workspace, including ones with no durable
    # dependency at all.
    from tz_ps_datawarehouse import StorageConfig
    from tz_ps_datawarehouse.adapters.outbound.duckdb_result_warehouse import (
        DuckDbResultWarehouse,
    )
    from tz_ps_datawarehouse.adapters.outbound.sqlite_job_store import SqliteJobStore
    from tz_ps_datawarehouse.adapters.outbound.sqlite_run_store import SqliteRunStore
    from tz_ps_durable_runner import (
        DbosExecutor,
        DurableConfig,
        DurableRuntime,
        launch,
        shutdown,
        workflows_url,
    )
    from tz_ps_runner import Runner

    def _build(solvers: SolverRegistry) -> Runner:
        storage = StorageConfig(root_path=str(durable_state_path))
        jobs = SqliteJobStore(storage.jobs_url())
        config = DurableConfig(backoff_seconds=0.01, backoff_rate=1.0)
        runner = Runner(
            run_store=SqliteRunStore(storage.jobs_url()),
            job_store=jobs,
            result_warehouse=DuckDbResultWarehouse(storage.results_path()),
            solvers=solvers,
            executor=DbosExecutor(jobs, config.retry_policy()),
        )
        launch(
            DurableRuntime(
                system_database_url=workflows_url(storage),
                work=runner.worker,
                completion=runner,
                config=config,
            )
        )
        return runner

    yield _build
    shutdown()
