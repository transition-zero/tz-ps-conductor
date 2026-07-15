"""Phase 5 (revised): the local PyPSA backend, its registration, and its
non-blocking submit.

Importing tz_ps_pypsa registers a real backend under the "pypsa" framework, and
its is_provisioned() truthfully reflects whether the pypsa runtime is installed.
submit() is non-blocking: it fires the solve onto a background thread and returns
before it finishes, reporting the outcome through the ambient update_job_status
handler when done. The actual NetworkModel -> pypsa.Network conversion + optimize
is out of scope here; this proves the backend plugs into the seam, runs off the
caller's thread, and fails cleanly.
"""

from __future__ import annotations

import importlib.util
import threading
import time
from collections.abc import Callable

import pytest
import tz_ps_pypsa
from tz_ps_dw_models import NetworkModel
from tz_ps_pypsa.local_solve import LocalPyPSABackend
from tz_ps_runner import JobStatus, Outcome, get_backend, job_store, result_store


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


def test_importing_the_package_registers_a_pypsa_backend() -> None:
    backend = get_backend(tz_ps_pypsa.FRAMEWORK_NAME)

    assert isinstance(backend, LocalPyPSABackend)


def test_is_provisioned_reflects_pypsa_availability() -> None:
    backend = LocalPyPSABackend()

    assert backend.is_provisioned() == _pypsa_installed()


def test_submit_without_the_runtime_fails_the_job_cleanly(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    # Force the unprovisioned branch regardless of the test environment. This is
    # a pre-check failure, not a solve, so it completes synchronously.
    monkeypatch.setattr("tz_ps_pypsa.local_solve._pypsa_is_importable", lambda: False)
    backend = LocalPyPSABackend()
    job_id = job_store().create()

    backend.submit(job_id, _model(), {})

    job = job_store().get(job_id)
    assert job is not None
    assert job.status is JobStatus.FAILED
    assert job.outcome is not None
    assert job.outcome.failure_reason == "solver_not_provisioned"


def test_submit_is_non_blocking(monkeypatch: pytest.MonkeyPatch) -> None:
    # With a spawn that defers the work rather than running it, submit must
    # return with the job still SUBMITTED — proof it did not run the solve inline.
    monkeypatch.setattr("tz_ps_pypsa.local_solve._pypsa_is_importable", lambda: True)
    payload = {"objective": 7.0}
    monkeypatch.setattr(
        "tz_ps_pypsa.local_solve._run_pypsa",
        lambda model, params: Outcome.success(result_store().put(payload)),
    )
    deferred: list[Callable[[], None]] = []
    backend = LocalPyPSABackend(spawn=deferred.append)
    job_id = job_store().create()

    backend.submit(job_id, _model(), {})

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
    # A real background thread, paused mid-solve, lets us observe that submit has
    # returned (we run assertions) while the job is RUNNING, then completes.
    monkeypatch.setattr("tz_ps_pypsa.local_solve._pypsa_is_importable", lambda: True)
    started = threading.Event()
    release = threading.Event()

    def paused_run(model: NetworkModel, params: object) -> Outcome:
        started.set()
        assert release.wait(timeout=2.0)
        return Outcome.success(result_store().put({"ok": True}))

    monkeypatch.setattr("tz_ps_pypsa.local_solve._run_pypsa", paused_run)
    backend = LocalPyPSABackend()  # default: real daemon thread
    job_id = job_store().create()

    backend.submit(job_id, _model(), {})

    assert started.wait(timeout=2.0)  # the solve thread started; submit already returned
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
    # When pypsa is present the convert+optimize path is the marked gap. On a
    # background thread a raise would vanish, so it is caught and recorded as a
    # failed job with an honest detail rather than silently pretending to solve.
    monkeypatch.setattr("tz_ps_pypsa.local_solve._pypsa_is_importable", lambda: True)
    backend = LocalPyPSABackend(spawn=lambda work: work())  # inline for determinism
    job_id = job_store().create()

    backend.submit(job_id, _model(), {})

    job = job_store().get(job_id)
    assert job is not None
    assert job.status is JobStatus.FAILED
    assert job.outcome is not None
    assert job.outcome.failure_reason == "solver_error"
    assert "not implemented" in (job.outcome.detail or "").lower()
