from __future__ import annotations

from collections.abc import Callable
from typing import Any

import anyio
import pytest
import tz_ps_pypsa
from mcp.types import CallToolResult, TextContent
from tz_ps_http.mcp import tool_support
from tz_ps_models import NetworkStatus
from tz_ps_testing.three_node import THREE_NODE_TIMESTEPS, build_three_node_components

from tz_ps_conductor import Network, Project

CallTool = Callable[..., CallToolResult]
_NETWORK = {"project": "aus", "network": "grid"}


def _text(result: CallToolResult) -> str:
    return " ".join(block.text for block in result.content if isinstance(block, TextContent))


def _content(result: CallToolResult) -> Any:
    assert not result.is_error, _text(result)
    return result.structured_content


@pytest.fixture
def three_node() -> str:
    """The version id the saved three-node network holds."""
    built = Network(name="grid", framework=tz_ps_pypsa.FRAMEWORK_NAME)
    built.timesteps = list(THREE_NODE_TIMESTEPS)
    for body in build_three_node_components():
        attributes = {
            key: value for key, value in body.items() if key not in ("component_type", "name")
        }
        built.add_component(body["component_type"], body["name"], **attributes)
    saved = Project.create("aus").save_network(built, title="create network")
    return str(saved.version_id)


def _solve(call_tool: CallTool, version_id: str, **arguments: Any) -> Any:
    started = _content(
        call_tool("solve_network", {**_NETWORK, "version_id": version_id, **arguments})
    )
    return _content(call_tool("get_run", {"run_id": started["run_id"], "wait_seconds": 50}))


def test_a_solve_is_followed_to_its_end_and_names_the_version_it_wrote(
    call_tool: CallTool, three_node: str
) -> None:
    # Act
    ended = _solve(call_tool, three_node)

    # Assert
    assert ended["status"] == "succeeded"
    assert ended["writes"] == "results"
    assert ended["input_version_id"] == three_node
    assert ended["output_version_id"] not in (None, three_node)
    assert isinstance(ended["objective"], float)
    written = Project.get("aus").get_network_record("grid", version_id=ended["output_version_id"])
    assert written.version.status is NetworkStatus.SUCCEEDED


def test_get_run_answers_at_once_when_asked_to_wait_0_seconds(
    call_tool: CallTool, three_node: str
) -> None:
    # Arrange
    started = _content(call_tool("solve_network", {**_NETWORK, "version_id": three_node}))

    # Act
    read = _content(call_tool("get_run", {"run_id": started["run_id"], "wait_seconds": 0}))

    # Assert
    assert read["run_id"] == started["run_id"]
    assert read["status"] in ("submitted", "running", "succeeded")


def test_a_wait_longer_than_the_cap_ends_at_the_cap(monkeypatch: pytest.MonkeyPatch) -> None:
    # Arrange
    monkeypatch.setattr(tool_support, "MAX_WAIT_SECONDS", 0.01)

    class _NoProgress:
        async def report_progress(self, *_: object) -> None: ...

    async def wait() -> int:
        with anyio.fail_after(5):
            return await tool_support.read_until_ended(
                lambda: 7,
                lambda _: False,
                _NoProgress(),  # type: ignore[arg-type]
                wait_seconds=1e9,
                label="never ends",
            )

    # Act
    answered = anyio.run(wait)

    # Assert
    assert answered == 7


def test_the_same_idempotency_key_answers_the_first_run(
    call_tool: CallTool, three_node: str
) -> None:
    # Arrange
    arguments = {**_NETWORK, "version_id": three_node, "idempotency_key": "retry-1"}
    first = _content(call_tool("solve_network", arguments))

    # Act
    second = _content(call_tool("solve_network", arguments))

    # Assert
    assert second["run_id"] == first["run_id"]
    assert _content(call_tool("list_runs", _NETWORK))["total"] == 1


def test_a_key_used_for_another_request_is_refused(call_tool: CallTool, three_node: str) -> None:
    # Arrange
    arguments = {**_NETWORK, "version_id": three_node, "idempotency_key": "retry-1"}
    _content(call_tool("solve_network", arguments))

    # Act
    result = call_tool("solve_network", {**arguments, "method": "pf"})

    # Assert
    assert result.is_error
    assert "retry-1" in _text(result)


def test_list_runs_finds_a_run_by_the_version_it_read(call_tool: CallTool, three_node: str) -> None:
    # Arrange
    ended = _solve(call_tool, three_node)

    # Act
    found = _content(call_tool("list_runs", {**_NETWORK, "version_id": three_node}))
    elsewhere = _content(call_tool("list_runs", {**_NETWORK, "version_id": "no-such-version"}))

    # Assert
    assert [run["run_id"] for run in found["runs"]] == [ended["run_id"]]
    assert found["next_offset"] is None
    assert elsewhere["runs"] == []


def test_an_option_the_method_does_not_declare_is_refused_and_nothing_runs(
    call_tool: CallTool, three_node: str
) -> None:
    # Act
    result = call_tool(
        "solve_network", {**_NETWORK, "version_id": three_node, "params": {"no_such_option": 1}}
    )

    # Assert
    assert result.is_error
    assert "no_such_option" in _text(result)
    assert _content(call_tool("list_runs", _NETWORK))["total"] == 0


def test_a_method_whose_precondition_the_version_does_not_meet_is_refused(
    call_tool: CallTool, three_node: str
) -> None:
    # Act
    result = call_tool(
        "solve_network", {**_NETWORK, "version_id": three_node, "method": "fix_optimal_dispatch"}
    )

    # Assert
    assert result.is_error
    assert _content(call_tool("list_runs", _NETWORK))["total"] == 0


def test_a_method_that_writes_inputs_says_its_version_holds_no_results(
    call_tool: CallTool, three_node: str
) -> None:
    # Arrange
    solved = _solve(call_tool, three_node)["output_version_id"]

    # Act
    fixed = _solve(call_tool, solved, method="fix_optimal_dispatch")

    # Assert
    assert fixed["status"] == "succeeded"
    assert fixed["writes"] == "inputs"
    written = Project.get("aus").get_network_record("grid", version_id=fixed["output_version_id"])
    assert written.version.status is not NetworkStatus.SUCCEEDED


def test_a_power_flow_runs_on_the_version_fix_optimal_dispatch_wrote(call_tool: CallTool) -> None:
    # Arrange
    built = Network(name="grid", framework=tz_ps_pypsa.FRAMEWORK_NAME)
    built.timesteps = ["t0", "t1"]
    built.add_component("Bus", "north")
    built.add_component("Load", "demand", bus="north", p_set=[10.0, 20.0])
    built.add_component(
        "Generator", "gas", bus="north", p_nom_extendable=True, capital_cost=5.0, marginal_cost=60.0
    )
    saved = str(Project.create("aus").save_network(built, title="create network").version_id)
    solved = _solve(call_tool, saved)["output_version_id"]
    fixed = _solve(call_tool, solved, method="fix_optimal_dispatch")["output_version_id"]

    # Act
    flowed = _solve(call_tool, fixed, method="pf")
    summary = _content(
        call_tool("get_results_summary", {**_NETWORK, "version_id": flowed["output_version_id"]})
    )

    # Assert
    assert flowed["status"] == "succeeded", flowed
    assert flowed["writes"] == "results"
    assert summary["objective"] is None
    assert "no objective" in summary["objective_detail"]


def test_cancel_run_refuses_a_run_that_succeeded(call_tool: CallTool, three_node: str) -> None:
    # Arrange
    ended = _solve(call_tool, three_node)

    # Act
    result = call_tool("cancel_run", {"run_id": ended["run_id"]})

    # Assert
    assert result.is_error
    assert "succeeded" in _text(result)


def test_the_log_reads_on_from_next_after_and_skips_no_line(
    call_tool: CallTool, three_node: str
) -> None:
    # Arrange
    run_id = _solve(call_tool, three_node)["run_id"]
    whole = _content(call_tool("get_run", {"run_id": run_id, "log_after": 0, "log_limit": 200}))

    # Act
    first = _content(call_tool("get_run", {"run_id": run_id, "log_after": 0, "log_limit": 2}))
    second = _content(
        call_tool(
            "get_run",
            {"run_id": run_id, "log_after": first["log"]["next_after"], "log_limit": 200},
        )
    )

    # Assert
    every = [line["seq"] for line in whole["log"]["lines"]]
    assert len(every) > 2
    assert [line["seq"] for line in first["log"]["lines"]] == every[:2]
    assert first["log"]["is_complete"] is False
    assert [line["seq"] for line in second["log"]["lines"]] == every[2:]
    assert second["log"]["is_complete"] is True


def test_log_limit_0_reads_no_log(call_tool: CallTool, three_node: str) -> None:
    # Arrange
    run_id = _solve(call_tool, three_node)["run_id"]

    # Act
    read = _content(call_tool("get_run", {"run_id": run_id, "log_limit": 0}))

    # Assert
    assert read["log"] is None


def test_get_run_refuses_a_run_no_store_holds(call_tool: CallTool) -> None:
    # Act
    result = call_tool("get_run", {"run_id": "no-such-run", "wait_seconds": 0})

    # Assert
    assert result.is_error
    assert "no-such-run" in _text(result)
