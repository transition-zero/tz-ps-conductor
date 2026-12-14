"""The HTTP contract of starting a workflow run: the status codes, the problem slugs and
the headers the route answers.

The workflow is one `load` and one `save`, so a run starts and ends without a solver. A
scenario that must keep a run live writes it to the workflow run store, as the process that
starts a run writes it.
"""

from __future__ import annotations

import sys
import time
from collections.abc import Iterator, Mapping
from contextlib import ExitStack, contextmanager
from types import ModuleType
from typing import Any
from uuid import uuid4

import pytest
from starlette.testclient import TestClient
from tz_ps_durable_runner.takeover import TakeOver
from tz_ps_models import WorkflowRunRequest, WorkflowRunStatus
from tz_ps_workflow import ProjectWorkflows, Var, Workflow, _registry
from tz_ps_workflow.steps import load

from tests.steps.api_client import (
    add_components,
    build_client_on,
    create_network,
    create_project,
    get,
    post,
)
from tests.support.waits import wait_until
from tz_ps_conductor.dependencies import get_persistence, get_workflow_run_store

_PROJECT = "Demo"
_NAME = "load-base"
_NETWORK = "base"
_WORKFLOWS = f"/api/projects/{_PROJECT}/workflows"
_RUNS = f"{_WORKFLOWS}/{_NAME}/runs"
_RUN_LISTING = f"/api/projects/{_PROJECT}/workflow-runs"
_EXECUTOR = "notebook"

_FORM: Mapping[str, Any] = {
    "name": _NAME,
    "variables": [{"name": "base", "type": "NetworkRef", "framework": "pypsa"}],
    "steps": [
        {"kind": "step", "id": "load", "step": "workflow.load", "input": {"$var": "base"}},
        {
            "kind": "step",
            "id": "save",
            "step": "workflow.save",
            "keywords": {"as_new_version_of": {"$var": "base"}},
        },
    ],
}

_BASE: Mapping[str, Any] = {"project": _PROJECT, "name": _NETWORK}

_START: Mapping[str, Any] = {"values": {"base": dict(_BASE)}}

_CODE_HASH = "9f86d081884c7d659a2feaa0c55ad015a3bf4f1b2b0b822cd15d6c15b0f00a08"

_LIVE = ("queued", "running")


@pytest.fixture
def client(monkeypatch: pytest.MonkeyPatch, storage_by_backend: dict[str, dict[str, str]]) -> Any:
    with ExitStack() as stack:
        built = build_client_on(stack, monkeypatch, storage_by_backend["versioned"])
        create_project(built, _PROJECT)
        create_network(built, _PROJECT, _NETWORK)
        yield built


def _store_workflow(client: TestClient, form: Mapping[str, Any] = _FORM) -> str:
    """Answers the current version id."""
    answered = post(client, _WORKFLOWS, {"title": "Load the base", "workflow": form})
    assert answered.status_code == 201, answered.text
    version_id: str = answered.json()["version"]["version_id"]
    return version_id


def _start(
    client: TestClient,
    body: Mapping[str, Any] = _START,
    headers: Mapping[str, str] | None = None,
) -> Any:
    return client.post(_RUNS, json=dict(body), headers=dict(headers or {}))


def _list_run_ids() -> set[str]:
    """Every run the store holds, so a refusal can show that it started none."""
    return {record.run_id for record in get_workflow_run_store().list()}


def _write_a_live_run(version_id: str, *, is_held: bool = True, workflow_name: str = _NAME) -> str:
    """A queued run of a stored workflow's first version, written as the process that
    starts one writes it, so the scenario keeps it live for as long as it needs. Without
    ``is_held`` its executor has no beat, as a process that stopped leaves it."""
    run_id = uuid4().hex
    # Without a live beat, the API's take-over loop takes the run from this writer.
    if is_held:
        get_persistence().heartbeat_store.record_beat(_EXECUTOR, time.time())
    get_workflow_run_store().create(
        run_id,
        WorkflowRunRequest(
            project=_PROJECT,
            workflow_name=workflow_name,
            workflow_version_id=version_id,
            workflow_first_version_id=version_id,
            code_hash=_CODE_HASH,
            values={},
        ),
        executor_id=_EXECUTOR,
    )
    return run_id


def _write_an_ended_run(version_id: str, *, workflow_name: str = _NAME) -> str:
    run_id = _write_a_live_run(version_id, workflow_name=workflow_name)
    get_workflow_run_store().record_outcome(run_id, _EXECUTOR, WorkflowRunStatus.SUCCEEDED)
    return run_id


def _write_an_ended_run_of_no_stored_workflow() -> str:
    """A run of a builder that no project stores, as a notebook's own ``Workflow.run``
    records one: it names neither a project nor a workflow."""
    run_id = uuid4().hex
    store = get_workflow_run_store()
    store.create(run_id, WorkflowRunRequest(code_hash=_CODE_HASH, values={}), executor_id=_EXECUTOR)
    store.record_outcome(run_id, _EXECUTOR, WorkflowRunStatus.SUCCEEDED)
    return run_id


def _wait_for_the_end(client: TestClient, run_id: str) -> Mapping[str, Any]:
    def has_ended() -> bool:
        return get(client, f"/api/workflow-runs/{run_id}").json()["status"] not in _LIVE

    wait_until(has_ended, "the workflow run to end")
    ended: Mapping[str, Any] = get(client, f"/api/workflow-runs/{run_id}").json()
    return ended


def _read_step_statuses(client: TestClient, run_id: str) -> dict[str, str]:
    page = get(client, f"/api/workflow-runs/{run_id}/steps").json()
    return {step["step_key"]: step["status"] for step in page["items"]}


def test_a_start_answers_202_with_the_run_its_workflow_and_its_version(
    client: TestClient,
) -> None:
    version_id = _store_workflow(client)

    answered = _start(client)

    assert answered.status_code == 202, answered.text
    body = answered.json()
    assert (body["name"], body["project"]) == (_NAME, _PROJECT)
    assert body["workflow_version_id"] == version_id
    assert body["is_cancel_requested"] is False
    assert answered.headers["Location"] == f"/api/workflow-runs/{body['id']}"


def test_a_start_with_the_current_if_match_answers_202(client: TestClient) -> None:
    version_id = _store_workflow(client)

    answered = _start(client, headers={"If-Match": f'"{version_id}"'})

    assert answered.status_code == 202, answered.text


def test_a_start_with_a_stale_if_match_answers_412_and_starts_nothing(
    client: TestClient,
) -> None:
    first = _store_workflow(client)
    client.put(
        f"{_WORKFLOWS}/{_NAME}",
        json={"title": "Second", "workflow": _FORM},
        headers={"If-Match": f'"{first}"'},
    )

    answered = _start(client, headers={"If-Match": f'"{first}"'})

    assert answered.status_code == 412
    assert answered.json()["type"].endswith("/precondition-failed")
    assert get(client, _RUN_LISTING).json()["items"] == []


def test_a_second_start_while_a_run_is_live_answers_409_with_the_live_run(
    client: TestClient,
) -> None:
    live = _write_a_live_run(_store_workflow(client))

    answered = _start(client)

    assert answered.status_code == 409
    body = answered.json()
    assert body["type"].endswith("/workflow-run-in-progress")
    assert body["run_id"] == live


def test_a_retry_with_one_idempotency_key_answers_the_first_run(client: TestClient) -> None:
    _store_workflow(client)
    key = {"Idempotency-Key": "0b7e2f4a-run-1"}
    first = _start(client, headers=key)
    assert first.status_code == 202, first.text

    answered = _start(client, headers=key)

    assert answered.status_code == 202, answered.text
    assert answered.json()["id"] == first.json()["id"]


def test_a_value_named_for_a_run_keyword_is_refused_not_a_500(client: TestClient) -> None:
    """The route expands `values` as keywords beside `solve_params` and `idempotency_key`,
    so a body value of either name collides and raises TypeError before any validation."""
    _store_workflow(client)

    answered = _start(client, {"values": {"solve_params": {}}})

    assert answered.status_code == 422, answered.text


def test_a_value_named_self_runs(client: TestClient) -> None:
    """The run call takes its workflow positionally, so `self` is a variable name like any
    other and reaches the run as its value."""
    form = {
        **_FORM,
        "variables": [*_FORM["variables"], {"name": "self", "type": "int", "default": 1}],
    }
    _store_workflow(client, form)

    answered = _start(client, {"values": {**_START["values"], "self": 5}})

    assert answered.status_code == 202, answered.text
    stored = get_workflow_run_store().get(answered.json()["id"])
    assert stored.request.values["self"] == 5


def test_a_start_from_a_run_id_that_holds_a_nul_character_is_refused(client: TestClient) -> None:
    """The id reaches the store as the body gives it, and a text column of PostgreSQL cannot
    hold NUL, so the schema refuses it before the lookup."""
    _store_workflow(client)

    answered = _start(client, {"from_run_id": "\x00", "from_step_key": "save"})

    assert answered.status_code == 422, answered.text


def test_an_empty_idempotency_key_is_refused_by_the_header_guard(client: TestClient) -> None:
    """The store raises EmptyIdempotencyKeyError, which no problem type maps, so an empty
    header must never reach it. `Header(min_length=1)` is what stops it."""
    _store_workflow(client)

    answered = _start(client, headers={"Idempotency-Key": ""})

    assert answered.status_code == 422, answered.text


def test_a_key_used_for_another_request_answers_409_idempotency_conflict(
    client: TestClient,
) -> None:
    _store_workflow(client)
    key = {"Idempotency-Key": "0b7e2f4a-run-1"}
    assert _start(client, headers=key).status_code == 202

    answered = _start(
        client, {"values": {"base": dict(_BASE)}, "solve_params": {"pypsa": {}}}, headers=key
    )

    assert answered.status_code == 409
    assert answered.json()["type"].endswith("/idempotency-conflict")


def test_refused_values_answer_422_with_one_entry_for_each_variable(
    client: TestClient,
) -> None:
    _store_workflow(
        client,
        {**_FORM, "variables": [*_FORM["variables"], {"name": "step_mw", "type": "float"}]},
    )

    answered = _start(client, {"values": {"step_mw": "twenty"}})

    assert answered.status_code == 422
    body = answered.json()
    assert body["type"].endswith("/invalid-workflow-values")
    assert [error["location"] for error in body["errors"]] == [
        "body.values.base",
        "body.values.step_mw",
    ]


def test_run_solve_params_that_tick_a_fix_answer_422_and_start_no_run(
    client: TestClient,
) -> None:
    _store_workflow(client)

    answered = _start(
        client,
        {
            "values": {"base": dict(_BASE)},
            "solve_params": {"pypsa": {"fix_optimal_dispatch": True}},
        },
    )

    assert answered.status_code == 422, answered.text
    body = answered.json()
    assert body["type"].endswith("/invalid-solve-params")
    assert [error["location"] for error in body["errors"]] == [
        "body.solve_params.pypsa.fix_optimal_dispatch"
    ]
    assert get(client, _RUN_LISTING).json()["total"] == 0


def test_a_network_version_that_is_not_current_answers_422(client: TestClient) -> None:
    _store_workflow(client)
    network = get(client, f"/api/projects/{_PROJECT}/networks/{_NETWORK}").json()
    stale = network["version_id"]
    added = add_components(
        client, ({"component_type": "Bus", "name": "second"},), _PROJECT, _NETWORK
    )
    assert added[0].status_code == 201, added[0].text

    answered = _start(client, {"values": {"base": {**_BASE, "version_id": stale}}})

    assert answered.status_code == 422
    body = answered.json()
    assert body["type"].endswith("/invalid-workflow-values")
    assert body["errors"][0]["location"] == "body.values.base"


def test_a_start_of_a_workflow_the_project_does_not_hold_answers_404(
    client: TestClient,
) -> None:
    answered = _start(client)

    assert answered.status_code == 404
    assert answered.json()["type"].endswith("/workflow-not-found")


def test_a_body_with_an_unknown_field_answers_422_validation_failed(client: TestClient) -> None:
    _store_workflow(client)

    answered = _start(client, {"values": {"base": dict(_BASE)}, "stop_after": "load"})

    assert answered.status_code == 422
    assert answered.json()["type"].endswith("/validation-failed")


def test_a_start_that_names_a_step_to_stop_after_ends_stopped_after_it(
    client: TestClient,
) -> None:
    _store_workflow(client)

    answered = _start(client, {**_START, "up_to": "load"})

    assert answered.status_code == 202, answered.text
    ended = _wait_for_the_end(client, answered.json()["id"])
    assert ended["status"] == "stopped", ended
    assert _read_step_statuses(client, str(ended["id"])) == {"load": "succeeded"}


def test_a_start_from_a_step_of_an_earlier_run_reuses_the_steps_before_it(
    client: TestClient,
) -> None:
    """The earlier run stops after `load`, so its `save` never ran and the network is still
    at the version it pinned. The body names no value, so each one comes from that run."""
    _store_workflow(client)
    earlier = _start(client, {**_START, "up_to": "load"}).json()["id"]
    assert _wait_for_the_end(client, earlier)["status"] == "stopped"

    answered = _start(client, {"from_run_id": earlier, "from_step_key": "save"})

    assert answered.status_code == 202, answered.text
    ended = _wait_for_the_end(client, answered.json()["id"])
    assert ended["status"] == "succeeded", ended
    assert _read_step_statuses(client, str(ended["id"])) == {"load": "reused", "save": "succeeded"}


def test_a_start_from_a_step_answers_422_for_an_earlier_value_this_version_refuses(
    client: TestClient,
) -> None:
    """A continuation takes the earlier run's value for a variable the body leaves out, and
    this version gives `step_mw` another type, so the value that run recorded does not fit."""
    first = _store_workflow(client, _build_form_with_step_mw("float"))
    earlier = _start(
        client, {"values": {"base": dict(_BASE), "step_mw": 20.0}, "up_to": "load"}
    ).json()["id"]
    assert _wait_for_the_end(client, earlier)["status"] == "stopped"
    _save_version(client, _build_form_with_step_mw("str"), expected=first)

    answered = _start(client, {"from_run_id": earlier, "from_step_key": "save"})

    assert answered.status_code == 422, answered.text
    body = answered.json()
    assert body["type"].endswith("/invalid-workflow-values")
    assert [error["location"] for error in body["errors"]] == ["body.values.step_mw"]


def test_a_start_from_a_step_answers_422_for_a_version_the_network_does_not_hold(
    client: TestClient,
) -> None:
    """A continuation names a version as a start does, so a version no network holds joins
    the other refused values rather than answering 404 for the network."""
    _store_workflow(client)
    earlier = _start(client, {**_START, "up_to": "load"}).json()["id"]
    assert _wait_for_the_end(client, earlier)["status"] == "stopped"
    asked = {**_BASE, "version_id": "no-such-version"}

    answered = _start(
        client, {"values": {"base": asked}, "from_run_id": earlier, "from_step_key": "save"}
    )

    assert answered.status_code == 422, answered.text
    body = answered.json()
    assert body["type"].endswith("/invalid-workflow-values")
    assert [error["location"] for error in body["errors"]] == ["body.values.base"]


def _build_form_with_step_mw(value_type: str) -> Mapping[str, Any]:
    return {**_FORM, "variables": [*_FORM["variables"], {"name": "step_mw", "type": value_type}]}


def _save_version(client: TestClient, form: Mapping[str, Any], *, expected: str) -> None:
    answered = client.put(
        f"{_WORKFLOWS}/{_NAME}",
        json={"title": "Second", "workflow": form},
        headers={"If-Match": f'"{expected}"'},
    )
    assert answered.status_code == 200, answered.text


def test_a_start_from_a_run_that_the_store_does_not_hold_answers_404(
    client: TestClient,
) -> None:
    _store_workflow(client)

    answered = _start(client, {**_START, "from_run_id": "no-such-run", "from_step_key": "save"})

    assert answered.status_code == 404
    assert answered.json()["type"].endswith("/workflow-run-not-found")


def test_a_start_from_a_run_that_has_not_ended_answers_409(client: TestClient) -> None:
    live = _write_a_live_run(_store_workflow(client))
    held = _list_run_ids()

    answered = _start(client, {**_START, "from_run_id": live, "from_step_key": "save"})

    assert answered.status_code == 409
    assert answered.json()["type"].endswith("/earlier-run-not-ended")
    assert _list_run_ids() == held


def test_a_start_from_a_live_run_of_another_workflow_answers_422_not_409(
    client: TestClient,
) -> None:
    """A caller who waited for that run to end would then meet this refusal, so the refusal
    that holds whatever the run does comes first."""
    _store_workflow(client)
    other = _store_workflow(client, {**_FORM, "name": "other"})
    live = _write_a_live_run(other, workflow_name="other")
    held = _list_run_ids()

    answered = _start(client, {**_START, "from_run_id": live, "from_step_key": "save"})

    assert answered.status_code == 422, answered.text
    assert answered.json()["type"].endswith("/earlier-run-of-another-workflow")
    assert _list_run_ids() == held


def test_a_start_from_a_step_the_workflow_does_not_hold_answers_422(client: TestClient) -> None:
    ended = _write_an_ended_run(_store_workflow(client))
    held = _list_run_ids()

    answered = _start(client, {**_START, "from_run_id": ended, "from_step_key": "no-such-step"})

    assert answered.status_code == 422
    assert answered.json()["type"].endswith("/step-key-not-found")
    assert _list_run_ids() == held


def test_a_start_from_a_run_of_another_workflow_answers_422(client: TestClient) -> None:
    _store_workflow(client)
    other = _store_workflow(client, {**_FORM, "name": "other"})
    ended = _write_an_ended_run(other, workflow_name="other")
    held = _list_run_ids()

    answered = _start(client, {**_START, "from_run_id": ended, "from_step_key": "save"})

    assert answered.status_code == 422
    assert answered.json()["type"].endswith("/earlier-run-of-another-workflow")
    assert _list_run_ids() == held


def test_a_start_from_a_run_that_recorded_no_step_answers_422(client: TestClient) -> None:
    """The run ended with no step row, as one whose outputs a sweep took leaves, so the
    output that `save` reuses is not there."""
    ended = _write_an_ended_run(_store_workflow(client))
    held = _list_run_ids()

    answered = _start(client, {**_START, "from_run_id": ended, "from_step_key": "save"})

    assert answered.status_code == 422
    assert answered.json()["type"].endswith("/earlier-output-not-found")
    assert _list_run_ids() == held


def test_a_start_from_a_run_of_no_stored_workflow_answers_422(client: TestClient) -> None:
    _store_workflow(client)
    ended = _write_an_ended_run_of_no_stored_workflow()
    held = _list_run_ids()

    answered = _start(client, {**_START, "from_run_id": ended, "from_step_key": "save"})

    assert answered.status_code == 422
    assert answered.json()["type"].endswith("/earlier-run-not-stored")
    assert _list_run_ids() == held


def test_the_run_listing_filtered_by_workflow_holds_only_that_workflows_runs(
    client: TestClient,
) -> None:
    _store_workflow(client)
    _store_workflow(client, {**_FORM, "name": "other"})
    mine = _start(client).json()["id"]
    assert client.post(f"{_WORKFLOWS}/other/runs", json=dict(_START)).status_code == 202

    answered = get(client, f"{_RUN_LISTING}?workflow={_NAME}")

    assert answered.status_code == 200
    body = answered.json()
    assert [run["id"] for run in body["items"]] == [mine]
    assert body["total"] == 1


_OTHER_STEPS = """\
from tz_ps_conductor import Network
from tz_ps_workflow import step


@step(name="costs.set_fuel_cost", version=1)
def set_fuel_cost(net: Network) -> Network:
    return net
"""


def test_a_step_this_server_does_not_install_answers_422_step_not_available(
    client: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    _store_a_workflow_calling_an_unannounced_step(monkeypatch)

    answered = _start(client)

    assert answered.status_code == 422
    body = answered.json()
    assert body["type"].endswith("/step-not-available")
    assert "my_cost_steps" in body["detail"]


def _store_a_workflow_calling_an_unannounced_step(monkeypatch: pytest.MonkeyPatch) -> None:
    """A workflow whose code calls a step of a module that no `tz_ps_workflow.steps` entry
    point announces, as an image that lost a package would hold. The save refuses such a
    step, so the module is announced while the workflow is stored and the announcement
    then goes, which is what losing the package does."""
    steps = ModuleType("my_cost_steps")
    monkeypatch.setitem(sys.modules, "my_cost_steps", steps)
    exec(_OTHER_STEPS, steps.__dict__)
    built = (
        Workflow(_NAME)
        .add_network_variable("base", framework="pypsa")
        .add_step("load", load, Var("base"))
        .add_step("fuel", steps.set_fuel_cost)
    )
    with _announced("my_cost_steps"):
        ProjectWorkflows.get(_PROJECT).add(built, title="With a step no entry point announces")


def _cancel(client: TestClient, run_id: str) -> Any:
    return client.post(f"/api/workflow-runs/{run_id}/cancel")


@pytest.fixture
def no_take_over(monkeypatch: pytest.MonkeyPatch) -> None:
    """The API's own take-over loop takes a run that no live beat holds, which would make
    the cancel read a held run and leave it running."""
    monkeypatch.setattr(TakeOver, "run_cycle", lambda self: None)


def test_a_cancel_answers_202_with_the_run_marked(client: TestClient) -> None:
    live = _write_a_live_run(_store_workflow(client))

    answered = _cancel(client, live)

    assert answered.status_code == 202, answered.text
    body = answered.json()
    # The status too: the path that ends an unheld run marks it as well, so the mark alone
    # cannot tell a marked run from an ended one.
    assert (body["id"], body["status"], body["is_cancel_requested"]) == (live, "queued", True)


def test_a_cancel_of_a_run_no_live_process_holds_ends_it_and_frees_the_workflow(
    client: TestClient, no_take_over: None
) -> None:
    live = _write_a_live_run(_store_workflow(client), is_held=False)

    answered = _cancel(client, live)

    assert answered.json()["status"] == "cancelled"
    assert _start(client).status_code == 202


def test_a_cancel_of_a_run_that_has_ended_changes_nothing(client: TestClient) -> None:
    """The run ends as succeeded, so a cancel that wrote anything would read as cancelled."""
    live = _write_a_live_run(_store_workflow(client))
    get_workflow_run_store().record_outcome(live, _EXECUTOR, WorkflowRunStatus.SUCCEEDED)

    answered = _cancel(client, live)

    assert answered.status_code == 202, answered.text
    body = answered.json()
    assert (body["status"], body["is_cancel_requested"]) == ("succeeded", False)


def test_a_cancel_of_an_unknown_run_answers_404_workflow_run_not_found(
    client: TestClient,
) -> None:
    answered = _cancel(client, "no-such-run")

    assert answered.status_code == 404
    assert answered.json()["type"].endswith("/workflow-run-not-found")


@contextmanager
def _announced(module: str) -> Iterator[None]:
    """Announces ``module`` under the step entry point group for the block alone, and makes
    the registry discover again on the way in and on the way out."""
    announced = _registry._read_announcements()
    try:
        _registry._announced = (*announced, _registry._Announcement("test-steps", module))
        _registry._discovered = None
        yield
    finally:
        _registry._announced = announced
        _registry._discovered = None


_TOP_UP_NAME = "top-up-gas"

_TOP_UP_FORM: Mapping[str, Any] = {
    "name": _TOP_UP_NAME,
    "variables": [{"name": "base", "type": "NetworkRef", "framework": "pypsa"}],
    "functions": [
        {
            "name": "add-gas",
            "parameters": [
                {"name": "net", "type": "Network"},
                {"name": "mw", "type": "float", "default": 10.0},
            ],
            "steps": [
                {
                    "kind": "step",
                    "id": "add-gas-change",
                    "step": "workflow.change",
                    "keywords": {
                        "component_type": "Generator",
                        "name": "gas",
                        "p_nom": {"$add": {"$param": "mw"}},
                    },
                }
            ],
            "result": {"$output": "add-gas-change", "attributes": []},
        }
    ],
    "steps": [
        {"kind": "step", "id": "load", "step": "workflow.load", "input": {"$var": "base"}},
        {"kind": "call", "id": "head-start", "function": "add-gas"},
        {
            "kind": "loop_until",
            "id": "top-up-loop",
            "max_passes": 3,
            "on_limit": "stop",
            "body": [
                {
                    "kind": "call",
                    "id": "top-up",
                    "function": "add-gas",
                    "input": {"$loop_input": {}},
                    "arguments": {"mw": 20.0},
                },
                {
                    "kind": "finished_when",
                    "condition": {
                        "$compare": {"left": {"$pass_number": {}}, "operator": ">=", "right": 1}
                    },
                    "value": {"$output": "top-up", "attributes": []},
                },
            ],
        },
    ],
}


def _store_the_top_up_workflow(client: TestClient) -> None:
    added = add_components(
        client,
        (
            {"component_type": "Bus", "name": "zone"},
            {"component_type": "Generator", "name": "gas", "bus": "zone", "p_nom": 30.0},
        ),
        _PROJECT,
        _NETWORK,
    )
    assert [answer.status_code for answer in added] == [201, 201], [a.text for a in added]
    answered = post(client, _WORKFLOWS, {"title": "Top up the gas", "workflow": _TOP_UP_FORM})
    assert answered.status_code == 201, answered.text


def _start_the_top_up(client: TestClient, body: Mapping[str, Any]) -> Any:
    return client.post(f"{_WORKFLOWS}/{_TOP_UP_NAME}/runs", json=dict(body))


def test_a_run_up_to_a_step_inside_a_call_answers_stopped(client: TestClient) -> None:
    # Arrange
    _store_the_top_up_workflow(client)

    # Act
    answered = _start_the_top_up(client, {**_START, "up_to": "head-start/add-gas-change"})

    # Assert
    assert answered.status_code == 202, answered.text
    ended = _wait_for_the_end(client, answered.json()["id"])
    assert ended["status"] == "stopped", ended
    assert _read_step_statuses(client, str(ended["id"])) == {
        "load": "succeeded",
        "head-start": "stopped",
        "head-start/add-gas-change": "succeeded",
    }


def test_a_start_inside_a_call_of_a_pass_that_never_ran_is_refused(client: TestClient) -> None:
    # Arrange
    _store_the_top_up_workflow(client)
    earlier = _start_the_top_up(client, _START).json()["id"]
    assert _wait_for_the_end(client, earlier)["status"] == "succeeded"

    # Act
    answered = _start_the_top_up(
        client,
        {"from_run_id": earlier, "from_step_key": "top-up-loop/9/top-up/add-gas-change"},
    )

    # Assert
    assert answered.status_code == 422, answered.text
    assert answered.json()["type"].endswith("/step-key-not-found")
