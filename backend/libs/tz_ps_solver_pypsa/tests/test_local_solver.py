"""The in-process PyPSA solver and its plugin registration.

Discovery finds this package's entry point and registers the solver for the
"pypsa" framework. is_provisioned() truthfully reflects whether the pypsa runtime
is installed. submit() is non-blocking: it fires the solve onto a background
thread and returns before it finishes, reporting the outcome through the ambient
update_job_status handler. The convert+optimize itself is the tracked gap.
"""

from __future__ import annotations

import importlib.util
import threading
import time
from collections.abc import Callable

import pytest
from tz_ps_dw_models import NetworkModel
from tz_ps_runner import (
    FailureReason,
    JobStatus,
    Outcome,
    discover_solvers,
    get_solver,
    job_store,
    result_store,
)
from tz_ps_solver_pypsa.local_solve import LocalPyPSASolver


def _pypsa_installed() -> bool:
    return importlib.util.find_spec("pypsa") is not None


def _model() -> NetworkModel:
    return NetworkModel(name="n", framework="pypsa")


def _wait_until(predicate: Callable[[], bool], timeout: float = 2.0) -> None:
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        if predicate():
            return
        time.sleep(0.01)
    raise AssertionError("condition not met within timeout")


def test_discovery_registers_the_solver_for_pypsa() -> None:
    discover_solvers()

    assert isinstance(get_solver("pypsa"), LocalPyPSASolver)


def test_is_provisioned_reflects_pypsa_availability() -> None:
    assert LocalPyPSASolver().is_provisioned() == _pypsa_installed()


def test_submit_without_the_runtime_fails_the_job_cleanly(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr("tz_ps_solver_pypsa.local_solve._pypsa_is_importable", lambda: False)
    job_id = job_store().create()

    LocalPyPSASolver().submit(job_id, _model(), {})

    job = job_store().get(job_id)
    assert job is not None
    assert job.status is JobStatus.FAILED
    assert job.outcome is not None
    assert job.outcome.failure_reason is FailureReason.SOLVER_NOT_PROVISIONED


def test_submit_is_non_blocking(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr("tz_ps_solver_pypsa.local_solve._pypsa_is_importable", lambda: True)
    payload = {"objective": 7.0}
    monkeypatch.setattr(
        "tz_ps_solver_pypsa.local_solve._run_pypsa",
        lambda model, params: Outcome.success(result_store().put(payload)),
    )
    deferred: list[Callable[[], None]] = []
    job_id = job_store().create()

    LocalPyPSASolver(spawn=deferred.append).submit(job_id, _model(), {})

    submitted = job_store().get(job_id)
    assert submitted is not None
    assert submitted.status is JobStatus.SUBMITTED  # not yet run
    assert len(deferred) == 1

    deferred[0]()  # now run the background work

    done = job_store().get(job_id)
    assert done is not None
    assert done.status is JobStatus.SUCCEEDED
    assert done.outcome is not None
    assert done.outcome.result_ref is not None
    assert result_store().get(done.outcome.result_ref) == payload


def test_submit_returns_while_the_solve_runs_on_another_thread(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr("tz_ps_solver_pypsa.local_solve._pypsa_is_importable", lambda: True)
    started = threading.Event()
    release = threading.Event()

    def paused_run(model: NetworkModel, params: object) -> Outcome:
        started.set()
        assert release.wait(timeout=2.0)
        return Outcome.success(result_store().put({"ok": True}))

    monkeypatch.setattr("tz_ps_solver_pypsa.local_solve._run_pypsa", paused_run)
    job_id = job_store().create()

    LocalPyPSASolver().submit(job_id, _model(), {})

    assert started.wait(timeout=2.0)  # solve thread started; submit already returned
    running = job_store().get(job_id)
    assert running is not None
    assert running.status is JobStatus.RUNNING

    release.set()
    _wait_until(
        lambda: (job := job_store().get(job_id)) is not None and job.status is JobStatus.SUCCEEDED
    )


def test_submit_with_runtime_but_no_converter_records_failure(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr("tz_ps_solver_pypsa.local_solve._pypsa_is_importable", lambda: True)
    job_id = job_store().create()

    LocalPyPSASolver(spawn=lambda work: work()).submit(job_id, _model(), {})

    job = job_store().get(job_id)
    assert job is not None
    assert job.status is JobStatus.FAILED
    assert job.outcome is not None
    assert job.outcome.failure_reason is FailureReason.SOLVER_ERROR
    assert "not implemented" in (job.outcome.detail or "").lower()
