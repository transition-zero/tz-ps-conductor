"""The sweep that deletes expired workflow runs while the server runs."""

from __future__ import annotations

import json
import logging
from collections.abc import Iterator, Mapping
from contextlib import contextmanager

import pytest
from fastapi.testclient import TestClient
from tz_ps_http.app import build_app
from tz_ps_models import WorkflowRunRequest, WorkflowRunStatus

from tests.support.waits import wait_until
from tz_ps_composer.dependencies import (
    ENV_VAR,
    clear_dependencies,
    get_config,
    get_run_retention,
    get_workflow_run_store,
    is_run_history_sweep_running,
    start_root_lock,
    start_run_history_sweep,
    stop_run_history_sweep,
)
from tz_ps_composer.run_history import RETENTION_BY_PLAN, Plan, RunHistoryConfig

_REQUEST = WorkflowRunRequest(project="Demo", workflow_name="raise-gas", code_hash="abc", values={})

_A_SHORT_INTERVAL = 0.05


class _Captured(logging.Handler):
    """Attached to the named logger itself: ``configure_logging`` sets ``propagate`` to
    False, so caplog's handler on the root never sees these records."""

    def __init__(self) -> None:
        super().__init__(level=logging.NOTSET)
        self.messages: list[str] = []

    def emit(self, record: logging.LogRecord) -> None:
        self.messages.append(record.getMessage())


@contextmanager
def _capturing(name: str) -> Iterator[_Captured]:
    logger = logging.getLogger(name)
    captured = _Captured()
    logger.addHandler(captured)
    try:
        yield captured
    finally:
        logger.removeHandler(captured)


@pytest.fixture(autouse=True)
def _stop_the_sweep() -> Iterator[None]:
    yield
    stop_run_history_sweep()


def _use_config(
    monkeypatch: pytest.MonkeyPatch,
    default_storage: Mapping[str, object],
    run_history: Mapping[str, object],
) -> None:
    monkeypatch.setenv(
        ENV_VAR, json.dumps({"storage": dict(default_storage), "run_history": dict(run_history)})
    )
    clear_dependencies()


def _write_an_ended_run(run_id: str) -> None:
    store = get_workflow_run_store()
    store.create(run_id, _REQUEST, executor_id="executor-1")
    store.record_outcome(run_id, "executor-1", WorkflowRunStatus.SUCCEEDED)


def _write_the_two_runs_the_free_plan_cuts_to_one() -> None:
    """The free plan keeps the latest run of a workflow, so the first expires at once."""
    _write_an_ended_run("first")
    _write_an_ended_run("second")


def test_the_sweep_deletes_an_expired_run_at_once(
    monkeypatch: pytest.MonkeyPatch, default_storage: Mapping[str, object]
) -> None:
    _use_config(monkeypatch, default_storage, {"sweep_seconds": _A_SHORT_INTERVAL})
    start_root_lock()
    _write_the_two_runs_the_free_plan_cuts_to_one()

    start_run_history_sweep()

    wait_until(lambda: get_workflow_run_store().read_count() == 1, "the first run to go")


def test_the_sweep_says_how_many_runs_it_deleted(
    monkeypatch: pytest.MonkeyPatch,
    default_storage: Mapping[str, object],
) -> None:
    _use_config(monkeypatch, default_storage, {"sweep_seconds": _A_SHORT_INTERVAL})
    start_root_lock()
    _write_the_two_runs_the_free_plan_cuts_to_one()

    with _capturing("tz_ps_workflow._durable_runs") as captured:
        start_run_history_sweep()
        wait_until(lambda: get_workflow_run_store().read_count() == 1, "the first run to go")

    assert any("deleted 1 expired workflow run" in message for message in captured.messages)


def test_a_process_that_holds_no_root_lock_starts_no_sweep(
    monkeypatch: pytest.MonkeyPatch, default_storage: Mapping[str, object]
) -> None:
    """A notebook does not hold the root, so it must not delete a run with the plan of its
    own config."""
    _use_config(monkeypatch, default_storage, {"sweep_seconds": _A_SHORT_INTERVAL})

    start_run_history_sweep()

    assert not is_run_history_sweep_running()


def test_a_sweep_that_raises_is_logged_and_the_next_one_runs(
    monkeypatch: pytest.MonkeyPatch,
    default_storage: Mapping[str, object],
) -> None:
    # Arrange
    _use_config(monkeypatch, default_storage, {"sweep_seconds": _A_SHORT_INTERVAL})
    start_root_lock()
    _write_the_two_runs_the_free_plan_cuts_to_one()
    _raise_on_the_first_sweep(monkeypatch)

    # Act
    with _capturing("tz_ps_composer.run_history") as captured:
        start_run_history_sweep()
        wait_until(lambda: get_workflow_run_store().read_count() == 1, "the first run to go")

    # Assert
    assert any("sweep failed" in message for message in captured.messages)


def _raise_on_the_first_sweep(monkeypatch: pytest.MonkeyPatch) -> None:
    store = get_workflow_run_store()
    listed = store.list_expired_runs
    failed = False

    def list_or_fail(*arguments: object, **keywords: object) -> list[str]:
        nonlocal failed
        if not failed:
            failed = True
            raise RuntimeError("the store is unreachable")
        return listed(*arguments, **keywords)  # type: ignore[arg-type]

    monkeypatch.setattr(store, "list_expired_runs", list_or_fail)


def test_stopping_the_sweep_ends_its_thread(
    monkeypatch: pytest.MonkeyPatch, default_storage: Mapping[str, object]
) -> None:
    _use_config(monkeypatch, default_storage, {"sweep_seconds": _A_SHORT_INTERVAL})
    start_root_lock()
    start_run_history_sweep()
    assert is_run_history_sweep_running()

    stop_run_history_sweep()

    assert not is_run_history_sweep_running()


def test_a_server_with_no_run_history_key_sweeps_with_the_free_plan(
    monkeypatch: pytest.MonkeyPatch, default_storage: Mapping[str, object]
) -> None:
    monkeypatch.setenv(ENV_VAR, json.dumps({"storage": dict(default_storage)}))
    clear_dependencies()

    assert get_run_retention() == RETENTION_BY_PLAN[Plan.FREE]


def test_the_interval_between_two_sweeps_comes_from_the_config(
    monkeypatch: pytest.MonkeyPatch, default_storage: Mapping[str, object]
) -> None:
    _use_config(monkeypatch, default_storage, {"sweep_seconds": 12.5})

    assert get_config(RunHistoryConfig).sweep_seconds == 12.5


def test_a_running_api_sweeps_and_stops_sweeping_when_it_shuts_down(
    monkeypatch: pytest.MonkeyPatch, default_storage: Mapping[str, object]
) -> None:
    """The lifespan starts the sweep after it takes the root lock, and stops it on the way
    out."""
    _use_config(monkeypatch, default_storage, {"sweep_seconds": _A_SHORT_INTERVAL})

    with TestClient(build_app()):
        _write_the_two_runs_the_free_plan_cuts_to_one()
        wait_until(lambda: get_workflow_run_store().read_count() == 1, "the first run to go")
        assert is_run_history_sweep_running()

    assert not is_run_history_sweep_running()
