"""The sweep that deletes expired workflow runs while the server runs."""

from __future__ import annotations

import json
import logging
import threading
import time
from collections.abc import Iterator, Mapping
from contextlib import contextmanager
from dataclasses import dataclass

import pytest
from fastapi.testclient import TestClient
from tz_ps_http.app import build_app
from tz_ps_models import WorkflowRunRequest, WorkflowRunStatus

from tests.support.waits import TIMEOUT_SECONDS, wait_until
from tz_ps_conductor import dependencies, run_history
from tz_ps_conductor.dependencies import (
    ENV_VAR,
    clear_dependencies,
    get_config,
    get_run_retention,
    get_runner,
    get_workflow_run_store,
    get_workflow_runs,
    is_run_history_sweep_running,
    start_root_lock,
    start_run_history_sweep,
    stop_run_history_sweep,
)
from tz_ps_conductor.run_history import RETENTION_BY_PLAN, Plan, RunHistoryConfig

_REQUEST = WorkflowRunRequest(project="Demo", workflow_name="raise-gas", code_hash="abc", values={})

_A_SHORT_INTERVAL = 0.05

_LONG_ENOUGH_FOR_THE_STOP_TO_START = 0.3

_LONGER_THAN_THE_STOP_WAIT = 1.0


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
        # The record goes before the line, so a wait on the count can end between the two.
        wait_until(
            lambda: any("deleted 1 expired workflow run" in line for line in captured.messages),
            "the deletion to be logged",
        )

    assert get_workflow_run_store().read_count() == 1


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
    with _capturing("tz_ps_conductor.run_history") as captured:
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


def test_a_sweep_reaching_the_composition_root_still_stops(
    monkeypatch: pytest.MonkeyPatch, default_storage: Mapping[str, object]
) -> None:
    """Each deletion reads the runner from the composition root, so the sweep thread takes
    the root's lock. A stop that held that lock while it waited would wait out its whole
    timeout and leave the thread running into the shutdown that follows."""
    _use_config(monkeypatch, default_storage, {"sweep_seconds": _A_SHORT_INTERVAL})
    start_root_lock()
    about_to_read_the_root = _sweep_through_the_composition_root(monkeypatch)
    start_run_history_sweep()
    assert about_to_read_the_root.wait(timeout=TIMEOUT_SECONDS)

    stop_run_history_sweep()

    assert not is_run_history_sweep_running()


def _sweep_through_the_composition_root(monkeypatch: pytest.MonkeyPatch) -> threading.Event:
    """A sweep that says it is about to read the runner, waits long enough for the stop to
    start, and then reads it. The order is what the test needs: the sweep must ask for the
    root's lock while the stop holds it."""
    about_to_read_the_root = threading.Event()
    engine = get_workflow_runs()
    assert engine is not None

    def discard_through_the_root(*arguments: object, **keywords: object) -> list[str]:
        about_to_read_the_root.set()
        time.sleep(_LONG_ENOUGH_FOR_THE_STOP_TO_START)
        get_runner()
        return []

    monkeypatch.setattr(engine, "discard_expired_runs", discard_through_the_root)
    return about_to_read_the_root


def test_a_sweep_that_outlives_its_stop_is_logged(
    monkeypatch: pytest.MonkeyPatch, default_storage: Mapping[str, object]
) -> None:
    """The shutdown goes on to stop the runner and the persistence that the sweep still
    holds, so a sweep that outlives its stop must not pass in silence."""
    _use_config(monkeypatch, default_storage, {"sweep_seconds": _A_SHORT_INTERVAL})
    start_root_lock()
    monkeypatch.setattr(run_history, "_STOP_SECONDS", _A_SHORT_INTERVAL)
    started = _sweep_that_outlives_its_stop(monkeypatch)
    start_run_history_sweep()
    assert started.wait(timeout=TIMEOUT_SECONDS)

    with _capturing("tz_ps_conductor.run_history") as captured:
        stop_run_history_sweep()

    assert any("still running" in message for message in captured.messages)


def _sweep_that_outlives_its_stop(monkeypatch: pytest.MonkeyPatch) -> threading.Event:
    started = threading.Event()
    engine = get_workflow_runs()
    assert engine is not None

    def discard_slowly(*arguments: object, **keywords: object) -> list[str]:
        started.set()
        time.sleep(_LONGER_THAN_THE_STOP_WAIT)
        return []

    monkeypatch.setattr(engine, "discard_expired_runs", discard_slowly)
    return started


def test_clearing_the_dependencies_lets_the_sweep_read_the_runner_before_it_stops(
    monkeypatch: pytest.MonkeyPatch, default_storage: Mapping[str, object]
) -> None:
    """``clear_dependencies`` holds the same lock and stops the runner inside it. Holding
    that lock while it waits leaves the sweep reading the runner after the runner stopped,
    which is the harm, and a thread that ends in time hides it."""
    _use_config(monkeypatch, default_storage, {"sweep_seconds": _A_SHORT_INTERVAL})
    start_root_lock()
    order = _record_the_order_of_the_root_read_and_the_runner_stop(monkeypatch)
    start_run_history_sweep()
    assert order.reached_the_root.wait(timeout=TIMEOUT_SECONDS)

    clear_dependencies()

    assert order.events == ["the sweep read the runner", "the runner stopped"], order.events


@dataclass
class _Order:
    reached_the_root: threading.Event
    events: list[str]


def _record_the_order_of_the_root_read_and_the_runner_stop(
    monkeypatch: pytest.MonkeyPatch,
) -> _Order:
    order = _Order(threading.Event(), [])
    engine = get_workflow_runs()
    assert engine is not None
    stop_the_runner = dependencies.stop_runner

    def discard_through_the_root(*arguments: object, **keywords: object) -> list[str]:
        order.reached_the_root.set()
        time.sleep(_LONG_ENOUGH_FOR_THE_STOP_TO_START)
        get_runner()
        order.events.append("the sweep read the runner")
        return []

    def stop_runner_and_say_so() -> None:
        order.events.append("the runner stopped")
        stop_the_runner()

    monkeypatch.setattr(engine, "discard_expired_runs", discard_through_the_root)
    monkeypatch.setattr(dependencies, "stop_runner", stop_runner_and_say_so)
    return order
