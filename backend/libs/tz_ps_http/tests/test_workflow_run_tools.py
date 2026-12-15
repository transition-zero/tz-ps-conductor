from __future__ import annotations

import re
import time
from collections.abc import Callable
from datetime import UTC, datetime
from typing import Any
from uuid import uuid4

import anyio
import pytest
import tz_ps_pypsa
from mcp import Client
from mcp.server.mcpserver import Context
from mcp.types import CallToolResult, TextContent, Tool
from tz_ps_datawarehouse import WorkflowRunFilter
from tz_ps_http.mcp import McpSettings, build_mcp_server, tool_support, workflow_run_tools
from tz_ps_models import (
    PreviewTable,
    StepPreview,
    StepRecord,
    StepStatus,
    VersionId,
    WorkflowRunRecord,
    WorkflowRunRequest,
)
from tz_ps_workflow import Branch, Equal, ProjectWorkflows, StoredWorkflow, Var, Workflow
from tz_ps_workflow._step_previews import StepPreviews
from tz_ps_workflow.steps import load, save, solve

from tz_ps_conductor import Network, Project
from tz_ps_conductor.capabilities import build_workflow_runs
from tz_ps_conductor.dependencies import get_persistence, get_workflow_run_store

pytestmark = pytest.mark.usefixtures("registered_frameworks")

CallTool = Callable[..., CallToolResult]

_PROJECT = "Demo"
_NAME = "load-base"
_NETWORK = "base"
_BASE = {"project": _PROJECT, "name": _NETWORK}
_EXECUTOR = "notebook"
_HANG_SECONDS = 600
_CODE_HASH = "9f86d081884c7d659a2feaa0c55ad015a3bf4f1b2b0b822cd15d6c15b0f00a08"


@pytest.fixture(autouse=True)
def project() -> Project:
    created = Project.create(_PROJECT)
    network = Network(name=_NETWORK, framework=tz_ps_pypsa.FRAMEWORK_NAME)
    network.project_name = _PROJECT
    network.add_component("Bus", "bus")
    network.save(title="v1")
    return created


def _workflows() -> ProjectWorkflows:
    return ProjectWorkflows.get(_PROJECT)


def _build(name: str = _NAME) -> Workflow:
    return (
        Workflow(name)
        .add_network_variable("base", framework=tz_ps_pypsa.FRAMEWORK_NAME)
        .add_step("load", load, Var("base"))
        .add_step("save", save, as_new_version_of=Var("base"))
    )


def _build_skipping() -> Workflow:
    return (
        Workflow(_NAME)
        .add_network_variable("base", framework=tz_ps_pypsa.FRAMEWORK_NAME)
        .add_variable("mode", str, default="skip")
        .add_step("load", load, Var("base"))
        .add_condition(
            "if-saving",
            Equal(Var("mode"), "save"),
            then=Branch().add_step("save", save, as_new_version_of=Var("base")),
            otherwise=Branch().add_step("keep", save, as_new_version_of=Var("base")),
        )
    )


def _store(workflow: Workflow | None = None) -> StoredWorkflow:
    return _workflows().add(workflow or _build(), title="First")


def _save_again(stored: StoredWorkflow) -> str:
    built = _build()
    built.add_variable("note", str, default="")
    saved = _workflows().save(
        built, title="Second", expected_version_id=VersionId(stored.version.version_id)
    )
    return saved.version.version_id


def _save_a_third(version_id: str) -> str:
    built = _build()
    built.add_variable("label", str, default="")
    saved = _workflows().save(built, title="Third", expected_version_id=VersionId(version_id))
    return saved.version.version_id


def _read_text(result: CallToolResult) -> str:
    [content] = result.content
    assert isinstance(content, TextContent)
    return content.text


def _read_refusal(result: CallToolResult) -> str:
    """The SDK puts ``Error executing tool <name>: `` before a tool error's message."""
    assert result.is_error, _read_text(result)
    return re.sub(r"^Error executing tool \w+: ", "", _read_text(result))


def _content(result: CallToolResult) -> dict[str, Any]:
    assert not result.is_error, _read_text(result)
    content: dict[str, Any] | None = result.structured_content
    assert content is not None
    return content


def _run(call_tool: CallTool, version_id: str, **arguments: Any) -> CallToolResult:
    sent = {
        "project": _PROJECT,
        "workflow": _NAME,
        "version_id": version_id,
        "values": {"base": dict(_BASE)},
        **arguments,
    }
    return call_tool("run_workflow", sent)


def _list_run_ids() -> set[str]:
    return {record.run_id for record in get_workflow_run_store().list()}


def _write_a_run(
    version_id: str,
    *,
    is_held: bool,
    workflow_name: str = _NAME,
    first_version_id: str | None = None,
    code_hash: str = _CODE_HASH,
    idempotency_key: str | None = None,
) -> str:
    """A queued run of a stored workflow's version, written as the process that starts one
    writes it. Without ``is_held`` its executor has no beat, as a process that stopped leaves
    it. With ``idempotency_key`` it is the run another caller started under that key with
    the value ``base``."""
    run_id = uuid4().hex
    if is_held:
        get_persistence().heartbeat_store.record_beat(_EXECUTOR, time.time())
    get_workflow_run_store().create(
        run_id,
        WorkflowRunRequest(
            project=_PROJECT,
            workflow_name=workflow_name,
            workflow_version_id=version_id,
            workflow_first_version_id=first_version_id or version_id,
            code_hash=code_hash,
            values={},
            given_variable_names=() if idempotency_key is None else ("base",),
        ),
        executor_id=_EXECUTOR,
        idempotency_key=idempotency_key,
    )
    return run_id


class _KeyClaimedAfterTheFirstLookup:
    """The run store the tools read, whose first lookup of a key misses while another
    caller then claims the key for ``claimed_version``. The library reads the store itself,
    so it finds the claimed run."""

    def __init__(self, claimed_version: str, first_version: str) -> None:
        self._claimed_version = claimed_version
        self._first_version = first_version
        self._store = get_workflow_run_store()
        self.claimed_run_id: str | None = None

    def find_by_idempotency_key(self, idempotency_key: str) -> WorkflowRunRecord | None:
        if self.claimed_run_id is not None:
            return self._store.find_by_idempotency_key(idempotency_key)
        self.claimed_run_id = _write_a_run(
            self._claimed_version,
            is_held=True,
            first_version_id=self._first_version,
            idempotency_key=idempotency_key,
        )
        return None

    def __getattr__(self, name: str) -> Any:
        return getattr(self._store, name)


class _UnreadableRunsLeftOut:
    """The run store the tools read, which leaves ``unreadable`` out of each window after
    taking it, as a store leaves out a run that a newer vocabulary wrote."""

    def __init__(self, unreadable: set[str]) -> None:
        self._unreadable = unreadable
        self._store = get_workflow_run_store()

    def list(
        self, filter: WorkflowRunFilter | None = None, *, offset: int = 0, limit: int | None = None
    ) -> list[WorkflowRunRecord]:
        window = self._store.list(filter, offset=offset, limit=limit)
        return [record for record in window if record.run_id not in self._unreadable]

    def __getattr__(self, name: str) -> Any:
        return getattr(self._store, name)


def _record_steps(run_id: str, *steps: StepRecord) -> None:
    store = get_workflow_run_store()
    store.mark_running(run_id)
    store.record_steps(run_id, steps)


def _step(step_key: str, status: StepStatus, **fields: Any) -> StepRecord:
    return StepRecord(step_key=step_key, status=status, started_at=datetime.now(UTC), **fields)


def _list_entries(run: dict[str, Any]) -> list[tuple[str, str]]:
    return [
        (entry.get("step_key") or entry["loop_key"], entry["status"])
        for entry in run["nodes"]["entries"]
    ]


def test_run_workflow_starts_the_version_and_get_workflow_run_follows_it_to_its_end(
    call_tool: CallTool, call_until_ended: CallTool
) -> None:
    # Arrange
    stored = _store()

    # Act
    started = _content(_run(call_tool, stored.version.version_id))
    ended = _content(call_until_ended("get_workflow_run", {"run_id": started["run_id"]}))

    # Assert
    assert (started["project"], started["workflow"], started["version_id"]) == (
        _PROJECT,
        _NAME,
        stored.version.version_id,
    )
    assert ended["run_id"] == started["run_id"]
    assert ended["status"] == "succeeded"
    assert ended["steps"]["counts"] == {"succeeded": 2}
    assert ended["finished_at"] is not None


def test_run_workflow_refuses_a_version_the_head_has_passed(call_tool: CallTool) -> None:
    # Arrange
    stored = _store()
    first = stored.version.version_id
    second = _save_again(stored)

    # Act
    result = _run(call_tool, first)

    # Assert
    assert _read_refusal(result) == (
        f"workflow {_NAME!r} is at version {second}, not {first}; read it with get_workflow, "
        f"then send version_id {second}"
    )
    assert _list_run_ids() == set()


def test_a_retry_under_the_same_key_answers_the_first_run_after_the_head_moved(
    call_tool: CallTool, call_until_ended: CallTool
) -> None:
    # Arrange
    stored = _store()
    first = stored.version.version_id
    started = _content(_run(call_tool, first, idempotency_key="retry-1"))
    call_until_ended("get_workflow_run", {"run_id": started["run_id"]})
    _save_again(stored)

    # Act
    retried = _content(_run(call_tool, first, idempotency_key="retry-1"))

    # Assert
    assert retried["run_id"] == started["run_id"]
    assert _list_run_ids() == {started["run_id"]}


def test_the_same_key_with_another_version_is_refused_naming_the_run_it_started(
    call_tool: CallTool, call_until_ended: CallTool
) -> None:
    # Arrange
    stored = _store()
    first = stored.version.version_id
    started = _content(_run(call_tool, first, idempotency_key="retry-1"))
    call_until_ended("get_workflow_run", {"run_id": started["run_id"]})
    second = _save_again(stored)

    # Act
    result = _run(call_tool, second, idempotency_key="retry-1")

    # Assert
    assert _read_refusal(result) == (
        f"idempotency key 'retry-1' started run {started['run_id']!r} of version {first}; "
        f"send version_id {first} to answer that run, or a new key to start version {second}"
    )
    assert _list_run_ids() == {started["run_id"]}


def test_a_key_held_for_an_older_version_answers_that_run_before_a_stale_version(
    call_tool: CallTool, call_until_ended: CallTool
) -> None:
    # Arrange
    stored = _store()
    first = stored.version.version_id
    started = _content(_run(call_tool, first, idempotency_key="retry-1"))
    call_until_ended("get_workflow_run", {"run_id": started["run_id"]})
    second = _save_again(stored)
    _save_a_third(second)

    # Act
    result = _run(call_tool, second, idempotency_key="retry-1")

    # Assert
    assert _read_refusal(result) == (
        f"idempotency key 'retry-1' started run {started['run_id']!r} of version {first}; "
        f"send version_id {first} to answer that run, or a new key to start version {second}"
    )
    assert _list_run_ids() == {started["run_id"]}


def test_a_key_another_caller_claims_for_another_version_between_the_lookups_is_refused(
    call_tool: CallTool, monkeypatch: pytest.MonkeyPatch
) -> None:
    # Arrange
    stored = _store()
    first = stored.version.version_id
    second = _save_again(stored)
    claiming = _KeyClaimedAfterTheFirstLookup(first, first)
    monkeypatch.setattr(workflow_run_tools, "get_workflow_run_store", lambda: claiming)

    # Act
    result = _run(call_tool, second, idempotency_key="retry-1")

    # Assert
    assert _read_refusal(result) == (
        f"idempotency key 'retry-1' started run {claiming.claimed_run_id!r} of version {first}; "
        f"send version_id {first} to answer that run, or a new key to start version {second}"
    )
    assert _list_run_ids() == {claiming.claimed_run_id}


def test_a_retry_whose_key_lands_before_the_head_check_answers_the_first_run(
    call_tool: CallTool, monkeypatch: pytest.MonkeyPatch
) -> None:
    # Arrange
    stored = _store()
    first = stored.version.version_id
    _save_again(stored)
    claiming = _KeyClaimedAfterTheFirstLookup(first, first)
    monkeypatch.setattr(workflow_run_tools, "get_workflow_run_store", lambda: claiming)

    # Act
    retried = _content(_run(call_tool, first, idempotency_key="retry-1"))

    # Assert
    assert retried["run_id"] == claiming.claimed_run_id
    assert _list_run_ids() == {claiming.claimed_run_id}


def test_run_workflow_refuses_a_key_longer_than_the_store_holds(call_tool: CallTool) -> None:
    # Arrange
    stored = _store()

    # Act
    result = _run(call_tool, stored.version.version_id, idempotency_key="k" * 2001)

    # Assert
    assert _read_refusal(result) == "idempotency_key holds 2001 bytes, and a key holds 2000 at most"
    assert _list_run_ids() == set()


def test_run_workflow_names_each_refused_value_and_its_problem(call_tool: CallTool) -> None:
    # Arrange
    stored = _store()

    # Act
    result = _run(
        call_tool,
        stored.version.version_id,
        values={"base": {"project": _PROJECT, "name": "missing"}, "nope": 1},
    )

    # Assert
    text = _read_refusal(result)
    assert text.startswith(
        f"the run values hold 2 problems: 'nope': the workflow {_NAME!r} has no variable "
        "'nope'; 'base': "
    )
    assert "missing" in text.removeprefix("the run values hold 2 problems: ")
    assert _list_run_ids() == set()


def test_run_workflow_refuses_a_second_run_naming_the_live_one_and_the_tools_for_it(
    call_tool: CallTool,
) -> None:
    # Arrange
    stored = _store()
    live = _write_a_run(stored.version.version_id, is_held=True)

    # Act
    result = _run(call_tool, stored.version.version_id)

    # Assert
    text = _read_refusal(result)
    assert repr(live) in text
    assert text.endswith("get_workflow_run follows it, and cancel_workflow_run stops it.")
    assert _list_run_ids() == {live}


def test_run_workflow_up_to_a_step_stops_and_the_node_page_answers_the_rest_not_started(
    call_tool: CallTool, call_until_ended: CallTool
) -> None:
    # Arrange
    stored = _store()
    started = _content(_run(call_tool, stored.version.version_id, up_to="load"))
    call_until_ended("get_workflow_run", {"run_id": started["run_id"]})

    # Act
    run = _content(call_tool("get_workflow_run", {"run_id": started["run_id"], "with_nodes": True}))

    # Assert
    assert run["status"] == "stopped"
    assert _list_entries(run) == [("load", "succeeded"), ("save", "not_started")]
    assert run["nodes"]["next_offset"] is None


def test_the_node_page_answers_a_node_an_if_skipped(
    call_tool: CallTool, call_until_ended: CallTool
) -> None:
    # Arrange
    stored = _store(_build_skipping())
    started = _content(_run(call_tool, stored.version.version_id))
    call_until_ended("get_workflow_run", {"run_id": started["run_id"]})

    # Act
    run = _content(call_tool("get_workflow_run", {"run_id": started["run_id"], "with_nodes": True}))

    # Assert
    assert ("save", "skipped") in _list_entries(run)
    assert ("keep", "succeeded") in _list_entries(run)


def test_the_node_page_is_cut_to_the_cap_and_reads_on_from_next_offset(
    call_tool: CallTool, call_until_ended: CallTool
) -> None:
    # Arrange
    stored = _store()
    started = _content(_run(call_tool, stored.version.version_id, up_to="load"))
    call_until_ended("get_workflow_run", {"run_id": started["run_id"]})
    asked = {"run_id": started["run_id"], "with_nodes": True}
    whole = call_tool("get_workflow_run", asked)
    cap = len(_read_text(whole).encode()) - 1

    # Act
    first = _content(call_tool("get_workflow_run", asked, max_response_bytes=cap))
    rest = _content(
        call_tool(
            "get_workflow_run",
            {**asked, "nodes_offset": first["nodes"]["next_offset"]},
            max_response_bytes=cap,
        )
    )

    # Assert
    assert _list_entries(first) == [("load", "succeeded")]
    assert first["nodes"]["next_offset"] == 1
    assert _list_entries(rest) == [("save", "not_started")]
    assert rest["nodes"]["next_offset"] is None


def test_run_workflow_refuses_a_step_key_the_workflow_does_not_hold(call_tool: CallTool) -> None:
    # Arrange
    stored = _store()

    # Act
    result = _run(call_tool, stored.version.version_id, up_to="no-such-step")

    # Assert
    assert _read_refusal(result) == (
        f"the workflow {_NAME!r} has no step, loop or pass with the key 'no-such-step'"
    )
    assert _list_run_ids() == set()


def test_get_workflow_run_refuses_a_run_the_store_does_not_hold(call_tool: CallTool) -> None:
    # Act
    result = call_tool("get_workflow_run", {"run_id": "no-such-run"})

    # Assert
    assert _read_refusal(result) == "no workflow run with id 'no-such-run'"


def test_get_workflow_run_answers_each_failed_step_with_its_detail(call_tool: CallTool) -> None:
    # Arrange
    stored = _store()
    run_id = _write_a_run(stored.version.version_id, is_held=True)
    _record_steps(
        run_id,
        _step("load", StepStatus.SUCCEEDED, finished_at=datetime.now(UTC)),
        _step(
            "save",
            StepStatus.FAILED,
            finished_at=datetime.now(UTC),
            error_type="ValueError",
            error_message="the network moved on",
        ),
    )

    # Act
    run = _content(call_tool("get_workflow_run", {"run_id": run_id}))

    # Assert
    assert run["steps"] == {
        "counts": {"succeeded": 1, "failed": 1},
        "running": [],
        "failed": [{"step_key": "save", "status": "failed", "detail": "the network moved on"}],
        "failed_total": 1,
    }


def test_a_failure_inside_a_pass_is_listed_and_counted_once(call_tool: CallTool) -> None:
    # Arrange
    stored = _store()
    run_id = _write_a_run(stored.version.version_id, is_held=True)
    failed = {"finished_at": datetime.now(UTC), "error_message": "the network moved on"}
    _record_steps(
        run_id,
        _step("raise-loop", StepStatus.FAILED, **failed),
        _step("raise-loop/1", StepStatus.FAILED, **failed),
        _step("raise-loop/1/solve-gas", StepStatus.FAILED, error_type="ValueError", **failed),
    )

    # Act
    run = _content(call_tool("get_workflow_run", {"run_id": run_id}))

    # Assert
    assert run["steps"] == {
        "counts": {"failed": 1},
        "running": [],
        "failed": [
            {
                "step_key": "raise-loop/1/solve-gas",
                "status": "failed",
                "detail": "the network moved on",
            }
        ],
        "failed_total": 1,
    }


def test_a_loop_run_to_its_pass_limit_is_counted_not_converged(call_tool: CallTool) -> None:
    # Arrange
    stored = _store()
    run_id = _write_a_run(stored.version.version_id, is_held=True)
    ended = {"finished_at": datetime.now(UTC)}
    _record_steps(
        run_id,
        _step("raise-loop", StepStatus.NOT_CONVERGED, **ended),
        _step("raise-loop/1", StepStatus.SUCCEEDED, **ended),
        _step("raise-loop/1/solve-gas", StepStatus.SUCCEEDED, **ended),
        _step("raise-loop/2", StepStatus.SUCCEEDED, **ended),
        _step("raise-loop/2/solve-gas", StepStatus.SUCCEEDED, **ended),
    )

    # Act
    run = _content(call_tool("get_workflow_run", {"run_id": run_id}))

    # Assert
    assert run["steps"] == {
        "counts": {"not_converged": 1, "succeeded": 2},
        "running": [],
        "failed": [{"step_key": "raise-loop", "status": "not_converged", "detail": None}],
        "failed_total": 1,
    }


def test_an_infeasible_solve_in_a_loop_that_did_not_converge_counts_both(
    call_tool: CallTool,
) -> None:
    # Arrange
    stored = _store()
    run_id = _write_a_run(stored.version.version_id, is_held=True)
    ended = {"finished_at": datetime.now(UTC)}
    _record_steps(
        run_id,
        _step("raise-loop", StepStatus.NOT_CONVERGED, **ended),
        _step("raise-loop/1", StepStatus.INFEASIBLE, detail="no supply", **ended),
        _step("raise-loop/1/solve-gas", StepStatus.INFEASIBLE, detail="no supply", **ended),
    )

    # Act
    run = _content(call_tool("get_workflow_run", {"run_id": run_id}))

    # Assert
    assert run["steps"]["counts"] == {"not_converged": 1, "infeasible": 1}
    assert [(step["step_key"], step["status"]) for step in run["steps"]["failed"]] == [
        ("raise-loop", "not_converged"),
        ("raise-loop/1/solve-gas", "infeasible"),
    ]
    assert run["steps"]["failed_total"] == 2


def _ask_with_progress(
    mcp_settings: McpSettings, arguments: dict[str, Any], messages: list[str | None]
) -> CallToolResult:
    async def record(progress: float, total: float | None, message: str | None) -> None:
        messages.append(message)

    async def ask() -> CallToolResult:
        with anyio.fail_after(_HANG_SECONDS):
            async with Client(build_mcp_server(mcp_settings)) as client:
                return await client.call_tool(
                    "get_workflow_run", arguments, progress_callback=record
                )

    return anyio.run(ask)


def test_get_workflow_run_waits_and_sends_progress_naming_the_steps_running_now(
    mcp_settings: McpSettings,
) -> None:
    # Arrange
    stored = _store()
    run_id = _write_a_run(stored.version.version_id, is_held=True)
    finished = {"finished_at": datetime.now(UTC)}
    _record_steps(
        run_id,
        _step("raise-loop", StepStatus.RUNNING),
        _step("raise-loop/1", StepStatus.SUCCEEDED, **finished),
        _step("raise-loop/1/solve-gas", StepStatus.SUCCEEDED, **finished),
        _step("raise-loop/2", StepStatus.RUNNING),
        _step("raise-loop/2/solve-gas", StepStatus.RUNNING),
    )
    messages: list[str | None] = []

    # Act
    run = _content(
        _ask_with_progress(mcp_settings, {"run_id": run_id, "wait_seconds": 1.2}, messages)
    )

    # Assert
    assert run["status"] == "running"
    assert run["steps"]["running"] == ["raise-loop/2/solve-gas"]
    assert run["steps"]["counts"] == {"running": 1, "succeeded": 1}
    assert messages
    assert set(messages) == {"running raise-loop/2/solve-gas"}


def test_a_progress_send_that_stalls_does_not_hold_the_answer_past_the_wait(
    mcp_settings: McpSettings, monkeypatch: pytest.MonkeyPatch
) -> None:
    # Arrange
    stored = _store()
    run_id = _write_a_run(stored.version.version_id, is_held=True)
    _record_steps(run_id, _step("load", StepStatus.RUNNING))

    async def stall(*arguments: object) -> None:
        await anyio.sleep_forever()

    monkeypatch.setattr(Context, "report_progress", stall)

    # Act
    result = _ask_with_progress(mcp_settings, {"run_id": run_id, "wait_seconds": 1.0}, [])

    # Assert
    assert _content(result)["status"] == "running"


def test_the_node_page_holds_a_node_where_failure_details_fill_the_summary(
    call_tool: CallTool, call_until_ended: CallTool
) -> None:
    # Arrange
    stored = _store()
    started = _content(_run(call_tool, stored.version.version_id, up_to="load"))
    call_until_ended("get_workflow_run", {"run_id": started["run_id"]})
    code_hash = get_workflow_run_store().get(started["run_id"]).request.code_hash
    run_id = _write_a_run(stored.version.version_id, is_held=True, code_hash=code_hash)
    _record_steps(
        run_id,
        _step("load", StepStatus.FAILED, finished_at=datetime.now(UTC), error_message="x" * 3000),
    )
    summary = call_tool("get_workflow_run", {"run_id": run_id})
    cap = len(_read_text(summary).encode())

    # Act
    run = _content(
        call_tool(
            "get_workflow_run",
            {"run_id": run_id, "with_nodes": True, "nodes_offset": 1},
            max_response_bytes=cap,
        )
    )

    # Assert
    assert (run["steps"]["failed"], run["steps"]["failed_total"]) == ([], 1)
    assert _list_entries(run) == [("save", "not_started")]


def test_a_first_node_whose_detail_is_over_the_cap_is_cut_and_the_page_reads_on(
    call_tool: CallTool, call_until_ended: CallTool
) -> None:
    # Arrange
    stored = _store()
    started = _content(_run(call_tool, stored.version.version_id, up_to="load"))
    call_until_ended("get_workflow_run", {"run_id": started["run_id"]})
    code_hash = get_workflow_run_store().get(started["run_id"]).request.code_hash
    run_id = _write_a_run(stored.version.version_id, is_held=True, code_hash=code_hash)
    _record_steps(
        run_id,
        _step("load", StepStatus.FAILED, finished_at=datetime.now(UTC), error_message="x" * 3000),
    )

    # Act
    run = _content(
        call_tool(
            "get_workflow_run", {"run_id": run_id, "with_nodes": True}, max_response_bytes=1500
        )
    )

    # Assert
    [entry] = run["nodes"]["entries"]
    assert (entry["step_key"], entry["detail_cut"]) == ("load", True)
    assert 0 < len(entry["detail"]) < 3000
    assert run["nodes"]["next_offset"] == 1


def test_cancel_workflow_run_cancels_a_run_no_process_holds(call_tool: CallTool) -> None:
    # Arrange
    stored = _store()
    run_id = _write_a_run(stored.version.version_id, is_held=False)

    # Act
    run = _content(call_tool("cancel_workflow_run", {"run_id": run_id}))

    # Assert
    assert run["run_id"] == run_id
    assert run["status"] == "cancelled"
    assert get_workflow_run_store().get(run_id).status == "cancelled"


def test_a_start_whose_state_is_over_the_cap_answers_the_run_it_started(
    call_tool: CallTool,
) -> None:
    # Arrange
    stored = _store()

    # Act
    started = _content(
        call_tool(
            "run_workflow",
            {
                "project": _PROJECT,
                "workflow": _NAME,
                "version_id": stored.version.version_id,
                "values": {"base": dict(_BASE)},
            },
            max_response_bytes=100,
        )
    )

    # Assert
    assert started == {
        "run_id": started["run_id"],
        "status": "queued",
        "state_omitted": True,
    }
    assert _list_run_ids() == {started["run_id"]}


def test_a_cancel_whose_state_is_over_the_cap_answers_the_run_it_cancelled(
    call_tool: CallTool,
) -> None:
    # Arrange
    stored = _store()
    run_id = _write_a_run(stored.version.version_id, is_held=False)

    # Act
    run = _content(call_tool("cancel_workflow_run", {"run_id": run_id}, max_response_bytes=100))

    # Assert
    assert run == {"run_id": run_id, "status": "cancelled", "state_omitted": True}
    assert get_workflow_run_store().get(run_id).status == "cancelled"


@pytest.mark.parametrize("tool", ["run_workflow", "cancel_workflow_run"])
def test_a_run_and_a_cancel_are_refused_without_the_workflow_engine(
    call_tool: CallTool, monkeypatch: pytest.MonkeyPatch, tool: str
) -> None:
    # Arrange
    stored = _store()
    run_id = _write_a_run(stored.version.version_id, is_held=False)
    monkeypatch.setattr(workflow_run_tools, "find_workflow_engine", lambda: None)
    arguments = {
        "run_workflow": {
            "project": _PROJECT,
            "workflow": _NAME,
            "version_id": stored.version.version_id,
            "values": {"base": dict(_BASE)},
        },
        "cancel_workflow_run": {"run_id": run_id},
    }[tool]

    # Act
    result = call_tool(tool, arguments)

    # Assert
    assert _read_refusal(result) == build_workflow_runs(False).detail
    assert _list_run_ids() == {run_id}
    assert get_workflow_run_store().get(run_id).status == "queued"


def test_the_run_reads_answer_without_the_workflow_engine(
    call_tool: CallTool, monkeypatch: pytest.MonkeyPatch
) -> None:
    # Arrange
    stored = _store()
    run_id = _write_a_run(stored.version.version_id, is_held=False)
    monkeypatch.setattr(workflow_run_tools, "find_workflow_engine", lambda: None)

    # Act
    read = call_tool("get_workflow_run", {"run_id": run_id})
    listed = call_tool("list_workflow_runs", {"project": _PROJECT})

    # Assert
    assert _content(read)["status"] == "queued"
    assert [run["run_id"] for run in _content(listed)["runs"]] == [run_id]


def test_list_workflow_runs_reads_a_renamed_workflow_s_runs_under_its_new_name(
    call_tool: CallTool,
) -> None:
    # Arrange
    stored = _store()
    run_id = _write_a_run(stored.version.version_id, is_held=False)
    _workflows().save(
        _build("load-base-2"),
        title="rename",
        expected_version_id=VersionId(stored.version.version_id),
        moved_from=_NAME,
    )

    # Act
    under_new = _content(
        call_tool("list_workflow_runs", {"project": _PROJECT, "workflow": "load-base-2"})
    )
    under_old = _content(call_tool("list_workflow_runs", {"project": _PROJECT, "workflow": _NAME}))

    # Assert
    assert [(run["run_id"], run["workflow"]) for run in under_new["runs"]] == [
        (run_id, "load-base-2")
    ]
    assert under_new["total"] == 1
    assert under_old["runs"] == []


def test_list_workflow_runs_keeps_the_runs_in_flight(call_tool: CallTool) -> None:
    # Arrange
    stored = _store()
    ended = _write_a_run(stored.version.version_id, is_held=False)
    get_workflow_run_store().record_cancel(ended, time.time())
    live = _write_a_run(stored.version.version_id, is_held=True)

    # Act
    page = _content(call_tool("list_workflow_runs", {"project": _PROJECT, "is_in_flight": True}))

    # Assert
    assert [run["run_id"] for run in page["runs"]] == [live]
    assert page["total"] == 1


def _write_runs_newest_first(count: int) -> list[str]:
    stored = _store()
    for _ in range(count):
        ended = _write_a_run(stored.version.version_id, is_held=False)
        get_workflow_run_store().record_cancel(ended, time.time())
    return [record.run_id for record in get_workflow_run_store().list()]


def test_list_workflow_runs_reads_past_a_window_of_unreadable_runs(
    call_tool: CallTool, monkeypatch: pytest.MonkeyPatch
) -> None:
    # Arrange
    newest, older, oldest = _write_runs_newest_first(3)
    store = _UnreadableRunsLeftOut({newest, older})
    monkeypatch.setattr(workflow_run_tools, "get_workflow_run_store", lambda: store)

    # Act
    first = _content(call_tool("list_workflow_runs", {"project": _PROJECT, "limit": 2}))
    rest = _content(
        call_tool(
            "list_workflow_runs",
            {"project": _PROJECT, "limit": 2, "offset": first["next_offset"]},
        )
    )

    # Assert
    assert (first["runs"], first["next_offset"]) == ([], 2)
    assert [run["run_id"] for run in rest["runs"]] == [oldest]
    assert rest["next_offset"] is None


def test_list_workflow_runs_cut_by_the_cap_reads_on_from_the_first_run_left_out(
    call_tool: CallTool, monkeypatch: pytest.MonkeyPatch
) -> None:
    # Arrange
    unreadable, newest, middle, oldest = _write_runs_newest_first(4)
    store = _UnreadableRunsLeftOut({unreadable})
    monkeypatch.setattr(workflow_run_tools, "get_workflow_run_store", lambda: store)
    asked = {"project": _PROJECT, "limit": 3}
    whole = call_tool("list_workflow_runs", asked)
    one_fewer = len(_read_text(whole).encode()) - 1

    # Act
    first = _content(call_tool("list_workflow_runs", asked, max_response_bytes=one_fewer))
    rest = _content(
        call_tool("list_workflow_runs", {"project": _PROJECT, "offset": first["next_offset"]})
    )

    # Assert
    assert [run["run_id"] for run in _content(whole)["runs"]] == [newest, middle]
    assert [run["run_id"] for run in first["runs"]] == [newest]
    assert [run["run_id"] for run in rest["runs"]] == [middle, oldest]


def test_list_workflow_run_steps_pages_the_steps_the_run_recorded(call_tool: CallTool) -> None:
    # Arrange
    stored = _store()
    run_id = _write_a_run(stored.version.version_id, is_held=True)
    _record_steps(
        run_id,
        _step("load", StepStatus.SUCCEEDED, finished_at=datetime.now(UTC)),
        _step("save", StepStatus.RUNNING),
    )

    # Act
    first = _content(call_tool("list_workflow_run_steps", {"run_id": run_id, "limit": 1}))
    rest = _content(
        call_tool("list_workflow_run_steps", {"run_id": run_id, "limit": 1, "offset": 1})
    )

    # Assert
    assert [(step["step_key"], step["status"]) for step in first["steps"]] == [
        ("load", "succeeded")
    ]
    assert (first["total"], first["next_offset"]) == (2, 1)
    assert [(step["step_key"], step["status"]) for step in rest["steps"]] == [("save", "running")]
    assert rest["next_offset"] is None


def test_a_first_step_over_the_cap_is_cut_and_the_page_reads_on(call_tool: CallTool) -> None:
    # Arrange
    stored = _store()
    run_id = _write_a_run(stored.version.version_id, is_held=True)
    ended = {"finished_at": datetime.now(UTC)}
    _record_steps(
        run_id,
        _step("years/1", StepStatus.SUCCEEDED, item=list(range(2000)), **ended),
        _step("years/1/save", StepStatus.FAILED, error_message="x" * 3000, **ended),
    )
    asked = {"run_id": run_id, "limit": 1}

    # Act
    first = _content(call_tool("list_workflow_run_steps", asked, max_response_bytes=1500))
    second = _content(
        call_tool(
            "list_workflow_run_steps",
            {**asked, "offset": first["next_offset"]},
            max_response_bytes=1500,
        )
    )

    # Assert
    [loop_pass] = first["steps"]
    assert (loop_pass["step_key"], loop_pass["item_omitted"]) == ("years/1", True)
    assert "item" not in loop_pass
    assert first["next_offset"] == 1
    [step] = second["steps"]
    assert (step["step_key"], step["detail_cut"]) == ("years/1/save", True)
    assert 0 < len(step["detail"]) < 3000
    assert second["next_offset"] is None


def test_list_workflow_run_steps_refuses_a_run_the_store_does_not_hold(
    call_tool: CallTool,
) -> None:
    # Act
    result = call_tool("list_workflow_run_steps", {"run_id": "no-such-run"})

    # Assert
    assert _read_refusal(result) == "no workflow run with id 'no-such-run'"


def test_run_workflow_refuses_latest_as_a_version(call_tool: CallTool) -> None:
    # Arrange
    _store()

    # Act
    result = _run(call_tool, "@latest")

    # Assert
    assert "String should match pattern" in _read_text(result)
    assert _list_run_ids() == set()


def test_the_run_tools_carry_their_annotations_and_the_reads_their_output_shape(
    tools: dict[str, Tool],
) -> None:
    # Assert
    assert tools["run_workflow"].annotations == tool_support.CREATES
    assert tools["cancel_workflow_run"].annotations == tool_support.CANCELS
    for name in ("get_workflow_run", "list_workflow_runs", "list_workflow_run_steps"):
        assert tools[name].annotations == tool_support.READ_ONLY
        assert tools[name].output_schema is not None


def _run_to_end(
    call_tool: CallTool, call_until_ended: CallTool, version_id: str, **arguments: Any
) -> str:
    started = _content(_run(call_tool, version_id, **arguments))
    call_until_ended("get_workflow_run", {"run_id": started["run_id"]})
    return str(started["run_id"])


def _run_from(
    call_tool: CallTool, version_id: str, earlier: str, step_key: str, **arguments: Any
) -> CallToolResult:
    sent = {
        "project": _PROJECT,
        "workflow": _NAME,
        "version_id": version_id,
        "from_run_id": earlier,
        "from_step_key": step_key,
        **arguments,
    }
    return call_tool("run_workflow", sent)


def _read_output(call_tool: CallTool, run_id: str, step_key: str, **options: Any) -> CallToolResult:
    return call_tool(
        "read_workflow_step_output", {"run_id": run_id, "step_key": step_key}, **options
    )


def _add_buses(count: int) -> None:
    network = Project.get(_PROJECT).get_network(_NETWORK)
    for number in range(count):
        network.add_component("Bus", f"bus-{number}")
    network.save(title="more buses")


def test_run_workflow_from_a_step_reuses_what_the_earlier_run_recorded_before_it(
    call_tool: CallTool, call_until_ended: CallTool
) -> None:
    # Arrange
    stored = _store()
    version_id = stored.version.version_id
    earlier = _run_to_end(call_tool, call_until_ended, version_id)

    # Act
    started = _content(_run_from(call_tool, version_id, earlier, "save"))
    ended = _content(call_until_ended("get_workflow_run", {"run_id": started["run_id"]}))

    # Assert
    assert ended["status"] == "succeeded"
    reused = {
        step.step_key: step.reused_from_run_id
        for step in get_workflow_run_store().list_steps(started["run_id"])
    }
    assert reused == {"load": earlier, "save": None}


def test_a_run_from_a_step_without_solve_params_reuses_the_earlier_run_s(
    call_tool: CallTool, call_until_ended: CallTool
) -> None:
    # Arrange
    stored = _store()
    version_id = stored.version.version_id
    given = {tz_ps_pypsa.FRAMEWORK_NAME: {"threads": 1}}
    earlier = _run_to_end(call_tool, call_until_ended, version_id, solve_params=given)

    # Act
    started = _content(_run_from(call_tool, version_id, earlier, "save"))

    # Assert
    assert get_workflow_run_store().get(started["run_id"]).request.solve_params == given


def test_a_run_from_a_step_with_empty_solve_params_clears_the_earlier_run_s(
    call_tool: CallTool, call_until_ended: CallTool
) -> None:
    # Arrange
    stored = _store()
    version_id = stored.version.version_id
    given = {tz_ps_pypsa.FRAMEWORK_NAME: {"threads": 1}}
    earlier = _run_to_end(call_tool, call_until_ended, version_id, solve_params=given)

    # Act
    started = _content(_run_from(call_tool, version_id, earlier, "save", solve_params={}))

    # Assert
    assert get_workflow_run_store().get(started["run_id"]).request.solve_params == {}


def test_a_retry_of_a_run_from_a_step_answers_the_first_run_after_the_head_moved(
    call_tool: CallTool, call_until_ended: CallTool
) -> None:
    # Arrange
    stored = _store()
    first = stored.version.version_id
    earlier = _run_to_end(call_tool, call_until_ended, first)
    started = _content(_run_from(call_tool, first, earlier, "save", idempotency_key="from-1"))
    call_until_ended("get_workflow_run", {"run_id": started["run_id"]})
    _save_again(stored)

    # Act
    retried = _content(_run_from(call_tool, first, earlier, "save", idempotency_key="from-1"))

    # Assert
    assert retried["run_id"] == started["run_id"]
    assert _list_run_ids() == {earlier, started["run_id"]}


@pytest.mark.parametrize(
    "from_run_id, from_step_key",
    [("earlier", "save"), ("earlier", "load"), ("no-such-run", "save")],
    ids=["the original step", "another step", "an unknown run"],
)
def test_a_run_from_a_step_under_a_key_held_for_another_version_is_refused_naming_its_run(
    call_tool: CallTool,
    call_until_ended: CallTool,
    from_run_id: str,
    from_step_key: str,
) -> None:
    # Arrange
    stored = _store()
    first = stored.version.version_id
    earlier = _run_to_end(call_tool, call_until_ended, first)
    started = _content(_run_from(call_tool, first, earlier, "save", idempotency_key="from-1"))
    call_until_ended("get_workflow_run", {"run_id": started["run_id"]})
    second = _save_again(stored)

    # Act
    result = _run_from(
        call_tool,
        second,
        earlier if from_run_id == "earlier" else from_run_id,
        from_step_key,
        idempotency_key="from-1",
    )

    # Assert
    assert _read_refusal(result) == (
        f"idempotency key 'from-1' started run {started['run_id']!r} of version {first}; "
        f"send version_id {first} to answer that run, or a new key to start version {second}"
    )
    assert _list_run_ids() == {earlier, started["run_id"]}


def test_a_run_from_a_step_key_the_workflow_does_not_hold_is_refused(
    call_tool: CallTool, call_until_ended: CallTool
) -> None:
    # Arrange
    stored = _store()
    version_id = stored.version.version_id
    earlier = _run_to_end(call_tool, call_until_ended, version_id)

    # Act
    result = _run_from(call_tool, version_id, earlier, "no-such-step")

    # Assert
    assert _read_refusal(result) == (
        f"the workflow {_NAME!r} has no step, loop or pass with the key 'no-such-step'"
    )
    assert _list_run_ids() == {earlier}


def test_a_run_from_a_run_the_store_does_not_hold_is_refused(call_tool: CallTool) -> None:
    # Arrange
    stored = _store()

    # Act
    result = _run_from(call_tool, stored.version.version_id, "no-such-run", "save")

    # Assert
    assert _read_refusal(result) == "no workflow run with id 'no-such-run'"
    assert _list_run_ids() == set()


def test_a_run_from_a_run_of_another_workflow_is_refused(
    call_tool: CallTool, call_until_ended: CallTool
) -> None:
    # Arrange
    other = _workflows().add(_build("other"), title="First")
    earlier = _run_to_end(call_tool, call_until_ended, other.version.version_id, workflow="other")
    stored = _store()

    # Act
    result = _run_from(call_tool, stored.version.version_id, earlier, "save")

    # Assert
    assert _read_refusal(result) == (
        f"the earlier run {earlier!r} is a run of the workflow 'other' of the project "
        f"{_PROJECT!r} at the version {other.version.version_id!r}, and a run from a step "
        f"reuses the outputs of a run of a version of {_NAME!r} of {_PROJECT!r}"
    )
    assert _list_run_ids() == {earlier}


def test_a_run_from_a_run_that_has_not_ended_is_refused(call_tool: CallTool) -> None:
    # Arrange
    stored = _store()
    earlier = _write_a_run(stored.version.version_id, is_held=True)

    # Act
    result = _run_from(call_tool, stored.version.version_id, earlier, "save")

    # Assert
    assert _read_refusal(result) == (
        f"the earlier run {earlier!r} is queued, and a run from a step reuses the outputs of "
        "a run that has ended"
    )
    assert _list_run_ids() == {earlier}


def test_a_run_from_an_earlier_run_without_a_step_key_is_refused(call_tool: CallTool) -> None:
    # Arrange
    stored = _store()

    # Act
    result = _run(call_tool, stored.version.version_id, from_run_id="any-run")

    # Assert
    assert "from_run_id and from_step_key are given together or not at all" in _read_text(result)
    assert result.is_error
    assert _list_run_ids() == set()


def test_read_workflow_step_output_answers_the_step_s_preview(
    call_tool: CallTool, call_until_ended: CallTool
) -> None:
    # Arrange
    stored = _store()
    run_id = _run_to_end(call_tool, call_until_ended, stored.version.version_id)

    # Act
    loaded = _content(_read_output(call_tool, run_id, "load"))
    saved = _content(_read_output(call_tool, run_id, "save"))

    # Assert
    assert (loaded["run_id"], loaded["step_key"], loaded["is_cut"]) == (run_id, "load", False)
    [table] = loaded["tables"]
    assert (table["name"], table["rows"][0][0], table["row_count"]) == ("Bus", "bus", 1)
    assert loaded["tables_total"] == 1
    assert (saved["value"]["project"], saved["value"]["name"]) == (_PROJECT, _NETWORK)
    assert saved["tables"] == []


def test_read_workflow_step_output_cuts_table_rows_to_the_cap_and_says_so(
    call_tool: CallTool, call_until_ended: CallTool
) -> None:
    # Arrange
    _add_buses(4)
    stored = _store()
    run_id = _run_to_end(call_tool, call_until_ended, stored.version.version_id)
    whole = _read_output(call_tool, run_id, "load")
    cap = len(_read_text(whole).encode()) - 1

    # Act
    cut = _content(_read_output(call_tool, run_id, "load", max_response_bytes=cap))

    # Assert
    [whole_table] = _content(whole)["tables"]
    [table] = cut["tables"]
    assert len(whole_table["rows"]) == 5
    assert 0 < len(table["rows"]) < 5
    assert table["rows"] == whole_table["rows"][: len(table["rows"])]
    assert table["row_count"] == 5
    assert (_content(whole)["is_cut"], cut["is_cut"]) == (False, True)


def _build_table(name: str, columns: int, rows: int) -> PreviewTable:
    return PreviewTable(
        name=name,
        columns=tuple(f"{name}-{column}" for column in range(columns)),
        rows=tuple(tuple(float(row + column) for column in range(columns)) for row in range(rows)),
        row_count=rows * 3,
    )


def _serve_preview(monkeypatch: pytest.MonkeyPatch, tables: tuple[PreviewTable, ...]) -> None:
    monkeypatch.setattr(
        StepPreviews,
        "read_preview",
        lambda self, step_key: StepPreview(
            step_key=step_key, value={"note": "x"}, is_cut=False, tables=tables
        ),
    )


def _build_answer_of(
    full: dict[str, Any],
    kept: list[dict[str, Any]],
    is_cut: bool,
    omitted: list[str] | None = None,
) -> dict[str, Any]:
    answer = {**full, "tables": kept, "is_cut": is_cut}
    if omitted is not None:
        answer["tables_omitted"] = omitted
    return answer


def test_read_workflow_step_output_skips_a_table_too_wide_for_the_cap_and_keeps_the_rest(
    call_tool: CallTool, call_until_ended: CallTool, monkeypatch: pytest.MonkeyPatch
) -> None:
    # Arrange
    stored = _store()
    run_id = _run_to_end(call_tool, call_until_ended, stored.version.version_id)
    _serve_preview(
        monkeypatch,
        (_build_table("Bus", 3, 5), _build_table("Wide", 300, 10), _build_table("Load", 3, 5)),
    )
    full = _content(_read_output(call_tool, run_id, "load"))
    first, wide, last = full["tables"]
    uncut = _build_answer_of(full, [first, last], False, ["Wide"])
    cap = tool_support.calculate_response_bytes(uncut)

    # Act
    cut = _content(_read_output(call_tool, run_id, "load", max_response_bytes=cap))

    # Assert
    assert cut == _build_answer_of(full, [first, last], True, ["Wide"])
    assert wide["name"] == "Wide"
    assert (cut["tables_total"], cut["is_cut"]) == (3, True)
    assert tool_support.calculate_response_bytes(cut) <= cap


def test_read_workflow_step_output_gives_the_rows_back_to_each_kept_table_in_turn(
    call_tool: CallTool, call_until_ended: CallTool, monkeypatch: pytest.MonkeyPatch
) -> None:
    # Arrange
    stored = _store()
    run_id = _run_to_end(call_tool, call_until_ended, stored.version.version_id)
    _serve_preview(monkeypatch, (_build_table("Bus", 3, 10), _build_table("Load", 3, 10)))
    full = _content(_read_output(call_tool, run_id, "load"))
    cap = tool_support.calculate_response_bytes(full) - 1

    # Act
    cut = _content(_read_output(call_tool, run_id, "load", max_response_bytes=cap))

    # Assert
    kept = {table["name"]: table["rows"] for table in cut["tables"]}
    assert {name: len(rows) for name, rows in kept.items()} == {"Bus": 10, "Load": 9}
    assert kept["Load"] == full["tables"][1]["rows"][:9]
    assert (cut["tables_total"], cut["is_cut"]) == (2, True)
    assert tool_support.calculate_response_bytes(cut) <= cap


def test_read_workflow_step_output_cuts_thousands_of_tables_quickly(
    call_tool: CallTool, call_until_ended: CallTool, monkeypatch: pytest.MonkeyPatch
) -> None:
    # Arrange
    stored = _store()
    run_id = _run_to_end(call_tool, call_until_ended, stored.version.version_id)
    _serve_preview(
        monkeypatch,
        tuple(_build_table(f"Generator.series-{number}", 3, 10) for number in range(4000)),
    )
    cap = 200_000

    # Act
    started = time.monotonic()
    cut = _content(_read_output(call_tool, run_id, "load", max_response_bytes=cap))
    elapsed = time.monotonic() - started

    # Assert
    assert elapsed < 5
    assert (cut["tables_total"], cut["is_cut"]) == (4000, True)
    assert 0 < len(cut["tables"]) <= 4000
    assert tool_support.calculate_response_bytes(cut) <= cap


def test_read_workflow_step_output_lists_the_skipped_tables_as_far_as_they_fit(
    call_tool: CallTool, call_until_ended: CallTool, monkeypatch: pytest.MonkeyPatch
) -> None:
    # Arrange
    stored = _store()
    run_id = _run_to_end(call_tool, call_until_ended, stored.version.version_id)
    names = [f"Generator.series-{number}" for number in range(400)]
    _serve_preview(monkeypatch, tuple(_build_table(name, 20, 10) for name in names))
    cap = 20_000

    # Act
    cut = _content(_read_output(call_tool, run_id, "load", max_response_bytes=cap))

    # Assert
    kept = [table["name"] for table in cut["tables"]]
    skipped = [name for name in names if name not in kept]
    listed = cut["tables_omitted"]
    assert kept == names[: len(kept)]
    assert 0 < len(listed) < len(skipped)
    assert listed == skipped[: len(listed)]
    assert tool_support.calculate_response_bytes(cut) <= cap


def test_read_workflow_step_output_cuts_a_large_preview_without_serialising_it_whole(
    call_tool: CallTool, call_until_ended: CallTool, monkeypatch: pytest.MonkeyPatch
) -> None:
    # Arrange
    stored = _store()
    run_id = _run_to_end(call_tool, call_until_ended, stored.version.version_id)
    names = [f"Generator.series-{number}" for number in range(20)]
    tables = tuple(_build_table(name, 5000, 10) for name in names)
    _serve_preview(monkeypatch, tables)
    cap = 1_000_000
    longest: list[int] = []
    serialize = tool_support.serialize_response

    def spy(page: Any) -> str:
        text = serialize(page)
        longest.append(len(text))
        return text

    monkeypatch.setattr(tool_support, "serialize_response", spy)

    # Act
    cut = _content(_read_output(call_tool, run_id, "load", max_response_bytes=cap))

    # Assert
    kept = cut["tables"]
    assert [table["name"] for table in kept] == names[: len(kept)]
    assert 0 < len(kept) < 20
    assert (cut["tables_total"], cut["is_cut"]) == (20, True)
    assert kept[0]["rows"] == [list(row) for row in tables[0].rows[: len(kept[0]["rows"])]]
    assert max(longest) <= cap


def test_read_workflow_step_output_answers_a_cut_that_leaves_no_table_when_it_fits_exactly(
    call_tool: CallTool, call_until_ended: CallTool, monkeypatch: pytest.MonkeyPatch
) -> None:
    # Arrange
    stored = _store()
    run_id = _run_to_end(call_tool, call_until_ended, stored.version.version_id)
    _serve_preview(monkeypatch, (_build_table("Wide", 300, 10),))
    full = _content(_read_output(call_tool, run_id, "load"))
    bare = _build_answer_of(full, [], True)
    cap = tool_support.calculate_response_bytes(bare)

    # Act
    cut = _content(_read_output(call_tool, run_id, "load", max_response_bytes=cap))

    # Assert
    assert cut == bare


def test_read_workflow_step_output_refuses_an_output_no_table_cut_brings_under_the_cap(
    call_tool: CallTool, call_until_ended: CallTool
) -> None:
    # Arrange
    stored = _store()
    run_id = _run_to_end(call_tool, call_until_ended, stored.version.version_id)

    # Act
    result = _read_output(call_tool, run_id, "save", max_response_bytes=40)

    # Assert
    text = _read_refusal(result)
    assert text.startswith("the output of step 'save' is ")
    assert text.endswith(
        " bytes without its tables, over the 40 a response may hold; raise mcp.max_response_bytes"
    )


def test_read_workflow_step_output_refuses_a_step_the_run_did_not_reach(
    call_tool: CallTool, call_until_ended: CallTool
) -> None:
    # Arrange
    stored = _store()
    run_id = _run_to_end(call_tool, call_until_ended, stored.version.version_id, up_to="load")

    # Act
    result = _read_output(call_tool, run_id, "save")

    # Assert
    assert _read_refusal(result) == (
        "the preview of the step 'save' is absent: the run did not reach the step, the step "
        "failed, or its preview could not be written; the status of the run's nodes says "
        "whether the step ran, and the step's detail, when the run recorded one, says why it "
        "failed. get_workflow_run with with_nodes gives the status of each node, and "
        "list_workflow_run_steps the detail of each step."
    )


def test_read_workflow_step_output_refuses_a_run_whose_outputs_were_deleted(
    call_tool: CallTool, call_until_ended: CallTool
) -> None:
    # Arrange
    stored = _store()
    run_id = _run_to_end(call_tool, call_until_ended, stored.version.version_id)
    store = get_workflow_run_store()
    store.mark_outputs_deleted(run_id, store.get(run_id).outputs_used_at)

    # Act
    result = _read_output(call_tool, run_id, "load")

    # Assert
    assert _read_refusal(result) == (
        "the outputs of this run were deleted a cache time after their last use; run the "
        "workflow again to read it"
    )


def test_read_workflow_step_output_refuses_a_run_the_store_does_not_hold(
    call_tool: CallTool,
) -> None:
    # Act
    result = _read_output(call_tool, "no-such-run", "load")

    # Assert
    assert _read_refusal(result) == "no workflow run with id 'no-such-run'"


def test_a_solve_step_s_output_names_the_solve_run_get_run_reads(
    call_tool: CallTool, call_until_ended: CallTool
) -> None:
    # Arrange
    network = Project.get(_PROJECT).get_network(_NETWORK)
    network.timesteps = ("t0", "t1")
    network.add_component("Load", "demand", bus="bus", p_set=[1.0, 2.0])
    network.add_component("Generator", "gas", bus="bus", p_nom=5.0, marginal_cost=10.0)
    network.save(title="solvable")
    solving = (
        Workflow(_NAME)
        .add_network_variable("base", framework=tz_ps_pypsa.FRAMEWORK_NAME)
        .add_step("load", load, Var("base"))
        .add_step("solve", solve)
    )
    stored = _store(solving)
    run_id = _run_to_end(call_tool, call_until_ended, stored.version.version_id)

    # Act
    output = _content(_read_output(call_tool, run_id, "solve"))
    solve_run = _content(call_tool("get_run", {"run_id": output["value"]["run_id"]}))

    # Assert
    assert solve_run["status"] == "succeeded"
    assert output["value"]["objective"] == pytest.approx(30.0)


def test_read_workflow_step_output_is_read_only_and_answers_its_shape(
    tools: dict[str, Tool],
) -> None:
    # Assert
    assert tools["read_workflow_step_output"].annotations == tool_support.READ_ONLY
    assert tools["read_workflow_step_output"].output_schema is not None
