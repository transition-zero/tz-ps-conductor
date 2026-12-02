from __future__ import annotations

from collections.abc import Callable
from pathlib import Path
from typing import Any

import pytest
from mcp.types import CallToolResult, TextContent

from tz_ps_conductor import Project

CallTool = Callable[..., CallToolResult]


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
    assert file == export_folder / f"grid-{ended['export_id']}.nc"
    assert ended["size_bytes"] == file.stat().st_size > 0
    assert again["path"] == ended["path"]
    assert [held.name for held in export_folder.iterdir()] == [file.name]


def test_a_network_name_no_file_name_can_hold_is_still_written_inside_the_folder(
    call_tool: CallTool,
    save_solved_network: Callable[..., str],
    export_folder: Path,
    export: Callable[..., Any],
) -> None:
    # Arrange
    solved = save_solved_network(network="north: 2030")

    # Act
    ended = export(solved, network="north: 2030")

    # Assert
    file = Path(ended["path"])
    assert file.parent == export_folder
    assert file.name == f"north__2030-{ended['export_id']}.nc"
    assert file.is_file()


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


def test_a_call_made_while_another_writes_the_file_is_refused_and_writes_nothing(
    call_tool: CallTool,
    call_until_ended: CallTool,
    save_solved_network: Callable[..., str],
    export_folder: Path,
) -> None:
    # Arrange
    started = _content(
        call_tool(
            "export_results",
            {"project": "aus", "network": "grid", "version_id": save_solved_network()},
        )
    )
    being_written = export_folder / f"grid-{started['export_id']}.nc.part"
    being_written.write_bytes(b"")

    # Act
    result = call_until_ended("get_export", {"export_id": started["export_id"]})

    # Assert
    assert result.is_error
    assert "call get_export again" in _text(result)
    assert [held.name for held in export_folder.iterdir()] == [being_written.name]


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
    file = export_folder / f"grid-{started['export_id']}.nc"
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
    assert [held.name for held in export_folder.iterdir()] == [file.name]
