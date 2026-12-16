from __future__ import annotations

import shutil
import threading
import time
from collections.abc import Callable
from pathlib import Path
from typing import Any

import pypsa
import pytest
from mcp.types import CallToolResult, TextContent
from tz_ps_files_pypsa import PyPSANetCDF
from tz_ps_http.mcp import export_tools

from tz_ps_conductor import Network, Project
from tz_ps_conductor.network_exports import NetworkExports

CallTool = Callable[..., CallToolResult]
_HANG_SECONDS = 600
_HELD_COPY_SECONDS = 30


def _text(result: CallToolResult) -> str:
    return " ".join(block.text for block in result.content if isinstance(block, TextContent))


def _content(result: CallToolResult) -> Any:
    assert not result.is_error, _text(result)
    return result.structured_content


@pytest.fixture
def export(call_tool: CallTool, call_until_ended: CallTool) -> Callable[..., Any]:
    def follow(version_id: str, network: str = "grid") -> Any:
        started = _content(
            call_tool(
                "export_results",
                {"project": "aus", "network": network, "version_id": version_id},
            )
        )
        return _content(call_until_ended("get_export", {"export_id": started["export_id"]}))

    return follow


def test_an_export_is_written_into_the_export_folder_under_the_server_s_name_for_it(
    call_tool: CallTool,
    save_solved_network: Callable[..., str],
    export_folder: Path,
    export: Callable[..., Any],
) -> None:
    # Arrange
    solved = save_solved_network()

    # Act
    ended = export(solved)
    again = _content(call_tool("get_export", {"export_id": ended["export_id"]}))

    # Assert
    assert ended["status"] == "succeeded"
    assert ended["version_id"] == solved
    file = Path(ended["path"])
    assert file == export_folder / "aus" / f"grid-v2-{ended['export_id']}.nc"
    assert ended["size_bytes"] == file.stat().st_size > 0
    assert again["path"] == ended["path"]
    assert list(export_folder.rglob("*.*")) == [file]


def test_an_export_holds_the_outputs_of_a_bus_named_as_another_but_for_its_letter_case(
    solve_network: Callable[..., str], letter_case_network: Network, export: Callable[..., Any]
) -> None:
    # Arrange
    solved = solve_network(letter_case_network)

    # Act
    ended = export(solved)

    # Assert
    prices = pypsa.Network(ended["path"]).buses_t.marginal_price
    assert {name: list(prices[name]) for name in prices.columns} == {
        "bus A": [10.0, 10.0, 10.0],
        "bus B": [30.0, 30.0, 30.0],
        "bus a": [50.0, 50.0, 50.0],
    }


def test_an_export_of_a_solve_with_integer_variables_holds_no_dual(
    solve_network: Callable[..., str], letter_case_network: Network, export: Callable[..., Any]
) -> None:
    # Arrange
    letter_case_network.update_component(
        "Generator", "gas at bus B", set={"committable": True, "p_min_pu": 0.1}
    )
    solved = solve_network(letter_case_network)

    # Act
    ended = export(solved)

    # Assert
    exported = pypsa.Network(ended["path"])
    assert exported.buses_t.marginal_price.empty
    assert exported.generators_t.mu_upper.empty
    assert list(exported.generators_t.p["gas at bus A"]) == [10.0, 20.0, 30.0]


def test_names_no_path_can_hold_are_still_written_inside_the_folder(
    call_tool: CallTool,
    call_until_ended: CallTool,
    save_solved_network: Callable[..., str],
    export_folder: Path,
) -> None:
    # Arrange
    solved = save_solved_network(project="aus: east", network="north: 2030")
    started = _content(
        call_tool(
            "export_results",
            {"project": "aus: east", "network": "north: 2030", "version_id": solved},
        )
    )

    # Act
    ended = _content(call_until_ended("get_export", {"export_id": started["export_id"]}))

    # Assert
    file = Path(ended["path"])
    assert file.parent == export_folder / "aus__east"
    assert file.name == f"north__2030-v2-{ended['export_id']}.nc"
    assert file.is_file()


def test_a_name_of_dots_alone_names_no_folder_above_the_export_folder() -> None:
    # Act
    names = [export_tools._build_safe_name(name) for name in ("..", ".", "", "a.b")]

    # Assert
    assert names == ["_", "_", "_", "a.b"]


def test_an_export_found_after_its_project_was_renamed_is_the_file_already_written(
    call_tool: CallTool, save_solved_network: Callable[..., str], export: Callable[..., Any]
) -> None:
    # Arrange
    ended = export(save_solved_network())
    Project.get("aus").rename("oceania")

    # Act
    again = _content(call_tool("get_export", {"export_id": ended["export_id"]}))

    # Assert
    assert again["path"] == ended["path"]
    assert Path(again["path"]).is_file()


def test_a_version_with_no_results_is_not_exported(
    call_tool: CallTool, save_solved_network: Callable[..., str]
) -> None:
    # Arrange
    save_solved_network()
    unsolved = Project.get("aus").list_versions("grid")[0].version_id

    # Act
    result = call_tool(
        "export_results", {"project": "aus", "network": "grid", "version_id": str(unsolved)}
    )

    # Assert
    assert result.is_error
    assert "no results" in _text(result)


def test_an_export_is_submitted_in_the_framework_s_results_format(
    call_tool: CallTool,
    save_solved_network: Callable[..., str],
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    # Arrange
    solved = save_solved_network()
    monkeypatch.setattr(PyPSANetCDF, "format", "another-slug")
    monkeypatch.setattr(
        NetworkExports, "_submit_to_the_executor", lambda exports, submitted: submitted
    )

    # Act
    started = _content(
        call_tool("export_results", {"project": "aus", "network": "grid", "version_id": solved})
    )

    # Assert
    submitted = export_tools._build_network_exports().get(started["export_id"])
    assert submitted.request.format == "another-slug"


def test_a_network_whose_framework_has_no_format_that_holds_results_is_not_exported(
    call_tool: CallTool,
    save_solved_network: Callable[..., str],
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    # Arrange
    solved = save_solved_network()
    monkeypatch.setattr(PyPSANetCDF, "holds_results", False)

    # Act
    result = call_tool(
        "export_results", {"project": "aus", "network": "grid", "version_id": solved}
    )

    # Assert
    assert result.is_error
    assert "no file format that holds the results of a pypsa network" in _text(result)


def test_an_export_whose_file_is_gone_is_refused_and_says_to_export_again(
    call_tool: CallTool, save_solved_network: Callable[..., str], export: Callable[..., Any]
) -> None:
    # Arrange
    ended = export(save_solved_network())
    Path(ended["path"]).unlink()

    # Act
    result = call_tool("get_export", {"export_id": ended["export_id"]})

    # Assert
    assert result.is_error
    assert "export the version again" in _text(result)


def _call_until_written(call_tool: CallTool, export_id: str, *, status: str) -> Any:
    """Calls get_export, with no wait of its own, until it answers ``status``."""
    deadline = time.monotonic() + _HANG_SECONDS
    while True:
        state = _content(call_tool("get_export", {"export_id": export_id, "wait_seconds": 0}))
        if state["status"] == status:
            return state
        assert state["status"] in ("queued", "running", "writing"), state
        assert time.monotonic() < deadline, f"the export never answered {status}"
        time.sleep(0.1)


def test_a_call_made_while_another_writes_the_file_answers_writing_and_writes_nothing(
    call_tool: CallTool,
    save_solved_network: Callable[..., str],
    export_folder: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    # Arrange
    monkeypatch.setattr(export_tools, "MAX_FOLLOW_UP_SECONDS", 0.2)
    started = _content(
        call_tool(
            "export_results",
            {"project": "aus", "network": "grid", "version_id": save_solved_network()},
        )
    )
    being_written = export_folder / "aus" / f"grid-v2-{started['export_id']}.nc.part"
    being_written.parent.mkdir()
    being_written.write_bytes(b"")

    # Act
    state = _call_until_written(call_tool, started["export_id"], status="writing")

    # Assert
    assert (state["path"], state["size_bytes"]) == (None, None)
    assert list(export_folder.rglob("*.*")) == [being_written]


def test_a_call_waits_for_the_file_for_the_part_of_its_wait_the_export_left_unused(
    call_tool: CallTool,
    save_solved_network: Callable[..., str],
    export_folder: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    # Arrange
    monkeypatch.setattr(export_tools, "MAX_FOLLOW_UP_SECONDS", 0.2)
    started = _content(
        call_tool(
            "export_results",
            {"project": "aus", "network": "grid", "version_id": save_solved_network()},
        )
    )
    being_written = export_folder / "aus" / f"grid-v2-{started['export_id']}.nc.part"
    being_written.parent.mkdir()
    being_written.write_bytes(b"")
    _call_until_written(call_tool, started["export_id"], status="writing")

    # Act
    before = time.monotonic()
    state = _content(
        call_tool("get_export", {"export_id": started["export_id"], "wait_seconds": 2})
    )
    waited = time.monotonic() - before

    # Assert
    assert state["status"] == "writing"
    assert waited >= 2


def test_a_copy_longer_than_the_call_goes_on_and_the_next_call_answers_the_file(
    call_tool: CallTool,
    save_solved_network: Callable[..., str],
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    # Arrange
    monkeypatch.setattr(export_tools, "MAX_FOLLOW_UP_SECONDS", 0.2)
    released = threading.Event()
    copy = shutil.copyfileobj

    def copy_once_released(*arguments: Any) -> None:
        released.wait(_HELD_COPY_SECONDS)
        copy(*arguments)

    monkeypatch.setattr(shutil, "copyfileobj", copy_once_released)
    started = _content(
        call_tool(
            "export_results",
            {"project": "aus", "network": "grid", "version_id": save_solved_network()},
        )
    )

    # Act
    try:
        during = _call_until_written(call_tool, started["export_id"], status="writing")
    finally:
        released.set()
    after = _call_until_written(call_tool, started["export_id"], status="succeeded")

    # Assert
    assert during["path"] is None
    assert Path(after["path"]).stat().st_size == after["size_bytes"] > 0


def test_get_export_refuses_an_export_no_store_holds(call_tool: CallTool) -> None:
    # Act
    result = call_tool("get_export", {"export_id": "no-such-export", "wait_seconds": 0})

    # Assert
    assert result.is_error
    assert "no-such-export" in _text(result)


def test_a_file_another_call_wrote_meanwhile_is_answered_and_not_copied_again(
    call_until_ended: CallTool,
    call_tool: CallTool,
    save_solved_network: Callable[..., str],
    export_folder: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    # Arrange
    started = _content(
        call_tool(
            "export_results",
            {"project": "aus", "network": "grid", "version_id": save_solved_network()},
        )
    )
    file = export_folder / "aus" / f"grid-v2-{started['export_id']}.nc"
    open_file = Path.open

    def write_the_file_as_the_part_file_opens(path: Path, mode: str = "r", **options: Any) -> Any:
        if mode == "xb":
            file.write_bytes(b"written by the other call")
        return open_file(path, mode, **options)

    monkeypatch.setattr(Path, "open", write_the_file_as_the_part_file_opens)

    # Act
    ended = _content(call_until_ended("get_export", {"export_id": started["export_id"]}))

    # Assert
    assert ended["path"] == str(file)
    assert file.read_bytes() == b"written by the other call"
    assert list(export_folder.rglob("*.*")) == [file]
