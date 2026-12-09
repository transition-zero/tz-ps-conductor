"""The steps here share ``lifecycle_context`` with api_lifecycle.py and keep the runner and
the responses a scenario compares in ``run_submission_context``."""

from __future__ import annotations

import json
from collections.abc import Mapping
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any

import pytest
from httpx2 import Response
from pytest_bdd import given, parsers, then, when
from tz_ps_datawarehouse import DurableRunStore, StorageConfig, build_solved_network_writer
from tz_ps_datawarehouse.adapters.outbound.sqlite.run_store import SqliteRunStore
from tz_ps_http.routes import get_runner_dependency
from tz_ps_models import (
    OBJECTIVE,
    FailureReason,
    Job,
    Outcome,
    Run,
    RunInput,
    RunMeasurements,
    RunTarget,
    RunView,
    SeriesIdentity,
    VersionId,
)
from tz_ps_ports import NetworkHandover, SolveError
from tz_ps_runner import HandoverSpace, Runner
from tz_ps_testing.in_memory_object_store import InMemoryObjectStore
from tz_ps_testing.solved_handover import write_solved_handover

from tests.steps.api_client import SNAPSHOT, build_client, get, network_url, post, use_storage
from tests.steps.api_lifecycle import (
    LifecycleContext,
    _body,
    _client,
    _start_with_solver,
    _stub_runner,
    _with_output,
)
from tz_ps_conductor.dependencies import get_config, get_persistence, get_warehouse


@dataclass
class RunSubmissionContext:
    runner: Runner | None = None
    store: _CompletingAfterTheFirstRead | None = None
    version_id: str = ""
    reads: list[Response] = field(default_factory=list)
    submissions: list[Response] = field(default_factory=list)


@pytest.fixture
def run_submission_context() -> RunSubmissionContext:
    return RunSubmissionContext()


class _NoopExecutor:
    def discard_solve(self, job_id: str) -> None:
        pass

    def cancel_solve(self, job_id: str) -> None:
        return None

    def submit_solve(
        self, job_id: str, input: RunInput, target: RunTarget, params: Mapping[str, object]
    ) -> None:
        return None


class _CompletingAfterTheFirstRead(SqliteRunStore):
    """Once armed, records the latest attempt's success just after the next read of a run
    returns: the window a worker's completion lands in while a poll is answering."""

    def __init__(self, url: str) -> None:
        super().__init__(url)
        self.is_armed = False

    def get(self, run_id: str) -> Run:
        run = super().get(run_id)
        self._complete(run_id)
        return run

    def get_latest_job(self, run_id: str) -> Job:
        attempt = super().get_latest_job(run_id)
        self._complete(run_id)
        return attempt

    def get_view(self, run_id: str) -> RunView:
        view = super().get_view(run_id)
        self._complete(run_id)
        return view

    def _complete(self, run_id: str) -> None:
        if not self.is_armed:
            return
        self.is_armed = False
        super().record_outcome(
            super().get_latest_job(run_id).job_id,
            Outcome.build_success(),
            output_version_id=VersionId("authored"),
            measurements=RunMeasurements(objective=1.23, solve_seconds=0.5),
        )


def _build_queueing_runner(run_store: DurableRunStore) -> Runner:
    warehouse = get_warehouse()
    return Runner(
        run_store=run_store,
        networks=warehouse.networks,
        projects=warehouse.projects,
        executor=_NoopExecutor(),
        handover=HandoverSpace(
            InMemoryObjectStore(), build_solved_network_writer(get_config(StorageConfig))
        ),
    )


def _start_with_runner(
    lifecycle_context: LifecycleContext, context: RunSubmissionContext, runner: Runner
) -> None:
    context.runner = runner
    lifecycle_context.client = build_client(
        lifecycle_context.stack, {get_runner_dependency: lambda: runner}
    )


@given("a running API whose runs wait in the queue")
def _(
    lifecycle_context: LifecycleContext,
    run_submission_context: RunSubmissionContext,
    run_store: DurableRunStore,
) -> None:
    _start_with_runner(lifecycle_context, run_submission_context, _build_queueing_runner(run_store))


@given(
    parsers.parse("a running API whose runs wait in the queue against an empty {backend} warehouse")
)
def _(
    lifecycle_context: LifecycleContext,
    run_submission_context: RunSubmissionContext,
    monkeypatch: pytest.MonkeyPatch,
    storage_by_backend: dict[str, dict[str, str]],
    backend: str,
) -> None:
    use_storage(monkeypatch, storage_by_backend[backend])
    runner = _build_queueing_runner(get_persistence().run_store)
    _start_with_runner(lifecycle_context, run_submission_context, runner)


@when("the run starts solving")
def _(lifecycle_context: LifecycleContext, run_submission_context: RunSubmissionContext) -> None:
    assert run_submission_context.runner is not None
    runs = run_submission_context.runner.runs
    runs.mark_running(runs.get_latest_job(lifecycle_context.run_id).job_id)


@given("a running API whose runs wait in the queue, on a store that can complete one")
def _(
    lifecycle_context: LifecycleContext,
    run_submission_context: RunSubmissionContext,
    tmp_path: Path,
) -> None:
    store = _CompletingAfterTheFirstRead(StorageConfig(root_path=str(tmp_path)).jobs_url)
    run_submission_context.store = store
    _start_with_runner(lifecycle_context, run_submission_context, _build_queueing_runner(store))


@given(
    parsers.parse(
        'a running API whose solver reports generator "{name}" with a p of "{value}" '
        "and whose runs can be attempted again"
    )
)
def _(
    lifecycle_context: LifecycleContext,
    run_submission_context: RunSubmissionContext,
    run_store: DurableRunStore,
    name: str,
    value: str,
) -> None:
    runner = _stub_runner(run_store, _with_output(name, value))
    _start_with_runner(lifecycle_context, run_submission_context, runner)


@given(parsers.parse('a running API whose solver refuses the model as "{reason}" without a detail'))
def _(lifecycle_context: LifecycleContext, run_store: DurableRunStore, reason: str) -> None:
    def _refuse(handover: NetworkHandover) -> NetworkHandover:
        raise SolveError(FailureReason(reason))

    _start_with_solver(lifecycle_context, run_store, _refuse)


@given("a running API whose solver reports no objective")
def _(lifecycle_context: LifecycleContext, run_store: DurableRunStore) -> None:
    def _solve(handover: NetworkHandover) -> NetworkHandover:
        return write_solved_handover(
            handover,
            metadata={},
            timesteps=(SNAPSHOT,),
            series={SeriesIdentity("Generator", "gas", "p"): (30.0,)},
        )

    _start_with_solver(lifecycle_context, run_store, _solve)


@given(
    parsers.parse(
        "a running API whose solver reports an objective of {objective:f} and nothing else"
    )
)
def _(lifecycle_context: LifecycleContext, run_store: DurableRunStore, objective: float) -> None:
    def _solve(handover: NetworkHandover) -> NetworkHandover:
        return write_solved_handover(handover, metadata={OBJECTIVE: objective})

    _start_with_solver(lifecycle_context, run_store, _solve)


@given(parsers.parse('the saved version of network "{network}" of "{project}" is noted'))
def _(
    lifecycle_context: LifecycleContext,
    run_submission_context: RunSubmissionContext,
    network: str,
    project: str,
) -> None:
    response = get(_client(lifecycle_context), network_url(project, network))
    run_submission_context.version_id = response.json()["version_id"]


@when(parsers.parse('a run submission is attempted for "{project}"/"{network}"'))
def _(lifecycle_context: LifecycleContext, project: str, network: str) -> None:
    lifecycle_context.response = post(
        _client(lifecycle_context), f"{network_url(project, network)}/runs"
    )


@when("the run is fetched")
def _(lifecycle_context: LifecycleContext, run_submission_context: RunSubmissionContext) -> None:
    response = get(_client(lifecycle_context), f"/api/runs/{lifecycle_context.run_id}")
    run_submission_context.reads.append(response)
    lifecycle_context.response = response


@when(parsers.parse('the run "{run_id}" is fetched'))
def _(lifecycle_context: LifecycleContext, run_id: str) -> None:
    lifecycle_context.response = get(_client(lifecycle_context), f"/api/runs/{run_id}")


@when(parsers.parse('the results of the run "{run_id}" are read'))
def _(lifecycle_context: LifecycleContext, run_id: str) -> None:
    lifecycle_context.response = get(_client(lifecycle_context), f"/api/runs/{run_id}/results")


@when("the run's attempt is set to complete as the next read of it returns")
def _(run_submission_context: RunSubmissionContext) -> None:
    assert run_submission_context.store is not None
    run_submission_context.store.is_armed = True


@when("the run is attempted again")
def _(lifecycle_context: LifecycleContext, run_submission_context: RunSubmissionContext) -> None:
    assert run_submission_context.runner is not None
    run_submission_context.runner.runs.create_job(lifecycle_context.run_id)


@when(parsers.parse('a run of "{project}"/"{network}" is submitted with idempotency key "{key}"'))
def _(
    lifecycle_context: LifecycleContext,
    run_submission_context: RunSubmissionContext,
    project: str,
    network: str,
    key: str,
) -> None:
    _submit_with_key(lifecycle_context, run_submission_context, project, network, key)


@when(parsers.parse('a run of "{project}"/"{network}" is submitted with a blank idempotency key'))
def _(
    lifecycle_context: LifecycleContext,
    run_submission_context: RunSubmissionContext,
    project: str,
    network: str,
) -> None:
    _submit_with_key(lifecycle_context, run_submission_context, project, network, "")


@when(
    parsers.parse(
        'a run of "{project}"/"{network}" naming method "{method}" is submitted with '
        'idempotency key "{key}"'
    )
)
def _(
    lifecycle_context: LifecycleContext,
    run_submission_context: RunSubmissionContext,
    project: str,
    network: str,
    method: str,
    key: str,
) -> None:
    _submit_with_key(
        lifecycle_context, run_submission_context, project, network, key, {"method": method}
    )


def _submit_with_key(
    lifecycle_context: LifecycleContext,
    context: RunSubmissionContext,
    project: str,
    network: str,
    key: str,
    body: dict[str, str] | None = None,
) -> None:
    response = _client(lifecycle_context).post(
        f"{network_url(project, network)}/runs", headers={"Idempotency-Key": key}, json=body
    )
    context.submissions.append(response)
    lifecycle_context.response = response


@then(parsers.parse("the response is served as {media_type}"))
def _(lifecycle_context: LifecycleContext, media_type: str) -> None:
    assert lifecycle_context.response is not None
    content_type = lifecycle_context.response.headers["content-type"]
    assert content_type.split(";")[0].strip() == media_type, content_type


@then(parsers.parse('the problem title reads "{title}"'))
def _(lifecycle_context: LifecycleContext, title: str) -> None:
    assert _body(lifecycle_context)["title"] == title, _body(lifecycle_context)


@then("the problem detail says the run has no results")
def _(lifecycle_context: LifecycleContext) -> None:
    detail = _body(lifecycle_context)["detail"]
    assert detail == f"run '{lifecycle_context.run_id}' has no results", detail


@then(parsers.parse('the run names network "{network}" of "{project}" at the noted version'))
def _(
    lifecycle_context: LifecycleContext,
    run_submission_context: RunSubmissionContext,
    network: str,
    project: str,
) -> None:
    assert run_submission_context.version_id
    assert _body(lifecycle_context)["network"] == {
        "project": project,
        "name": network,
        "version_id": run_submission_context.version_id,
    }, _body(lifecycle_context)


@then(
    parsers.parse(
        "the results name the run and an objective of {objective:f}, "
        "with no snapshots, outputs or constraints"
    )
)
def _(lifecycle_context: LifecycleContext, objective: float) -> None:
    assert _body(lifecycle_context) == {
        "run_id": lifecycle_context.run_id,
        "objective": objective,
        "snapshots": [],
        "outputs": {},
        "constraints": [],
        "global_constraints": [],
    }, _body(lifecycle_context)


@then("the run is queued")
def _(lifecycle_context: LifecycleContext) -> None:
    assert _body(lifecycle_context)["status"] == "queued", _body(lifecycle_context)


@then("the listed run is queued")
def _(lifecycle_context: LifecycleContext) -> None:
    assert [run["status"] for run in _body(lifecycle_context)["items"]] == ["queued"]


@then(parsers.re(r"the run listing holds (?P<count>\d+) runs?"))
def _(lifecycle_context: LifecycleContext, count: str) -> None:
    body = _body(lifecycle_context)
    assert (len(body["items"]), body["total"]) == (int(count), int(count)), body


@then("the second submission names the run, network and Location of the first")
def _(run_submission_context: RunSubmissionContext) -> None:
    first, second = run_submission_context.submissions
    assert second.json()["id"] == first.json()["id"]
    assert second.json()["network"] == first.json()["network"]
    assert second.headers["location"] == first.headers["location"]


_FIELDS = ("status", "output_version_id", "objective", "solve_seconds")


def _read_fields(response: Response) -> list[Any]:
    run = response.json()
    return [run[name] for name in _FIELDS]


@then("the first read of the run reports it queued, with no output, objective or solve time")
def _(run_submission_context: RunSubmissionContext) -> None:
    assert _read_fields(run_submission_context.reads[0]) == ["queued", None, None, None]


@then(
    "the second read of the run reports it succeeded, with its output, "
    "an objective of 1.23 and a solve time of 0.5"
)
def _(run_submission_context: RunSubmissionContext) -> None:
    assert _read_fields(run_submission_context.reads[1]) == ["succeeded", "authored", 1.23, 0.5]


@when(parsers.parse('a run is submitted for "{project}"/"{network}" with method "{method}"'))
def _(lifecycle_context: LifecycleContext, project: str, network: str, method: str) -> None:
    response = post(
        _client(lifecycle_context), f"{network_url(project, network)}/runs", {"method": method}
    )
    lifecycle_context.response = response
    if response.status_code == 202:
        lifecycle_context.run_id = response.json()["id"]
        lifecycle_context.run_ids.append(lifecycle_context.run_id)


@when(
    parsers.parse(
        'a run is submitted for "{project}"/"{network}" with method "{method}" '
        "and solve params '{params}'"
    )
)
def _(
    lifecycle_context: LifecycleContext, project: str, network: str, method: str, params: str
) -> None:
    response = post(
        _client(lifecycle_context),
        f"{network_url(project, network)}/runs",
        {"method": method, "solve_params": json.loads(params)},
    )
    assert response.status_code == 202, response.text
    lifecycle_context.response = response
    lifecycle_context.run_id = response.json()["id"]
    lifecycle_context.run_ids.append(lifecycle_context.run_id)


@then(parsers.parse('the run reads method "{method}"'))
def _(lifecycle_context: LifecycleContext, method: str) -> None:
    assert _body(lifecycle_context)["method"] == method, _body(lifecycle_context)


@then(parsers.parse('the run is listed with method "{method}"'))
def _(lifecycle_context: LifecycleContext, method: str) -> None:
    listed = get(_client(lifecycle_context), "/api/runs").json()["items"]
    [run] = [run for run in listed if run["id"] == lifecycle_context.run_id]
    assert run["method"] == method, json.dumps(run)
