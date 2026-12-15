from __future__ import annotations

import re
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
_GRID = {"project": "aus", "network": "grid"}


def _text(result: CallToolResult) -> str:
    return " ".join(block.text for block in result.content if isinstance(block, TextContent))


def _content(result: CallToolResult) -> Any:
    assert not result.is_error, _text(result)
    return result.structured_content


@pytest.fixture
def export(call_tool: CallTool, call_until_ended: CallTool) -> Callable[..., Any]:
    def follow(version_id: str, network: str = "grid", **named: str) -> Any:
        started = _content(
            call_tool(
                "export_network",
                {"project": "aus", "network": network, "version_id": version_id, **named},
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
    assert file.parent == export_folder / "aus"
    assert re.fullmatch(r"grid-v2-[0-9a-f]{8}\.nc", file.name)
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
            "export_network",
            {"project": "aus: east", "network": "north: 2030", "version_id": solved},
        )
    )

    # Act
    ended = _content(call_until_ended("get_export", {"export_id": started["export_id"]}))

    # Assert
    file = Path(ended["path"])
    assert file.parent == export_folder / "aus__east"
    assert re.fullmatch(r"north__2030-v2-[0-9a-f]{8}\.nc", file.name)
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
        call_tool("export_network", {"project": "aus", "network": "grid", "version_id": solved})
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
        "export_network", {"project": "aus", "network": "grid", "version_id": solved}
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


def _build_export_file_path(export_folder: Path, export_id: str) -> Path:
    request = export_tools._build_network_exports().get(export_id).request
    return export_folder / request.project / request.file_name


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


def _wait_until_the_store_ends(export_id: str) -> None:
    """Reads the store, not get_export, which would write the file of an ended export."""
    deadline = time.monotonic() + _HANG_SECONDS
    while export_tools._build_network_exports().get(export_id).outcome is None:
        assert time.monotonic() < deadline, "the export never ended"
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
            "export_network",
            {"project": "aus", "network": "grid", "version_id": save_solved_network()},
        )
    )
    being_written = _build_export_file_path(export_folder, started["export_id"]).with_suffix(
        ".nc.part"
    )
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
            "export_network",
            {"project": "aus", "network": "grid", "version_id": save_solved_network()},
        )
    )
    being_written = _build_export_file_path(export_folder, started["export_id"]).with_suffix(
        ".nc.part"
    )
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
            "export_network",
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
            "export_network",
            {"project": "aus", "network": "grid", "version_id": save_solved_network()},
        )
    )
    file = _build_export_file_path(export_folder, started["export_id"])
    open_file = Path.open
    copied: list[Path] = []

    def write_the_file_as_the_part_file_opens(path: Path, mode: str = "r", **options: Any) -> Any:
        if mode == "xb":
            exports = export_tools._build_network_exports()
            _, exported = exports.open_file(started["export_id"])
            with exported:
                file.write_bytes(exported.read())
            exports.discard_file(started["export_id"])
        return open_file(path, mode, **options)

    def copy_and_note(source: Any, target: Any, *arguments: Any) -> None:
        copied.append(Path(target.name))

    # Act
    _wait_until_the_store_ends(started["export_id"])
    monkeypatch.setattr(Path, "open", write_the_file_as_the_part_file_opens)
    monkeypatch.setattr(shutil, "copyfileobj", copy_and_note)
    ended = _content(call_until_ended("get_export", {"export_id": started["export_id"]}))

    # Assert
    assert (ended["status"], ended["path"]) == ("succeeded", str(file))
    assert copied == []
    assert list(export_folder.rglob("*.*")) == [file]


def test_get_export_replaces_another_file_at_the_export_s_path_and_answers_its_own_size(
    call_tool: CallTool,
    call_until_ended: CallTool,
    save_solved_network: Callable[..., str],
    export_folder: Path,
) -> None:
    # Arrange
    started = _content(
        call_tool(
            "export_network",
            {**_GRID, "version_id": save_solved_network(), "file_name": "handover"},
        )
    )
    file = export_folder / "aus" / "handover.nc"
    file.parent.mkdir()
    file.write_bytes(b"another file")

    # Act
    written = _content(call_until_ended("get_export", {"export_id": started["export_id"]}))

    # Assert
    assert (written["status"], written["path"]) == ("succeeded", str(file))
    assert written["size_bytes"] == file.stat().st_size > len(b"another file")
    assert PyPSANetCDF().read(file).components
    assert list(export_folder.rglob("*.*")) == [file]


def test_a_later_export_under_one_file_name_replaces_the_earlier_file(
    call_tool: CallTool,
    call_until_ended: CallTool,
    save_solved_network: Callable[..., str],
    export_folder: Path,
) -> None:
    # Arrange
    solved = save_solved_network()
    unsolved = str(Project.get("aus").list_versions("grid")[0].version_id)
    first = _content(
        call_tool("export_network", {**_GRID, "version_id": solved, "file_name": "handover"})
    )
    earlier = _content(call_until_ended("get_export", {"export_id": first["export_id"]}))
    held = Path(earlier["path"]).read_bytes()
    second = _content(
        call_tool("export_network", {**_GRID, "version_id": unsolved, "file_name": "handover"})
    )

    # Act
    later = _content(call_until_ended("get_export", {"export_id": second["export_id"]}))

    # Assert
    assert (later["status"], later["path"]) == ("succeeded", earlier["path"])
    assert later["version_id"] == unsolved
    assert Path(later["path"]).read_bytes() != held
    assert later["size_bytes"] == Path(later["path"]).stat().st_size
    assert list(export_folder.rglob("*.*")) == [Path(later["path"])]


def test_an_export_whose_object_is_gone_refuses_an_earlier_export_s_file_of_its_name(
    call_tool: CallTool,
    call_until_ended: CallTool,
    save_solved_network: Callable[..., str],
) -> None:
    # Arrange
    solved = save_solved_network()
    unsolved = str(Project.get("aus").list_versions("grid")[0].version_id)
    first = _content(
        call_tool("export_network", {**_GRID, "version_id": solved, "file_name": "handover"})
    )
    earlier = _content(call_until_ended("get_export", {"export_id": first["export_id"]}))
    second = _content(
        call_tool("export_network", {**_GRID, "version_id": unsolved, "file_name": "handover"})
    )
    _wait_until_the_store_ends(second["export_id"])
    export_tools._build_network_exports().discard_file(second["export_id"])

    # Act
    result = call_tool("get_export", {"export_id": second["export_id"]})

    # Assert
    assert result.is_error
    assert "export the version again" in _text(result)
    assert Path(earlier["path"]).exists()


def test_the_part_file_holds_the_path_until_the_export_s_object_is_deleted(
    save_solved_network: Callable[..., str],
    export_folder: Path,
    export: Callable[..., Any],
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    # Arrange
    discard_file = NetworkExports.discard_file
    held: list[list[str]] = []

    def note_the_part_files(exports: NetworkExports, export_id: str) -> None:
        held.append(sorted(part.name for part in export_folder.rglob("*.part")))
        discard_file(exports, export_id)

    monkeypatch.setattr(NetworkExports, "discard_file", note_the_part_files)

    # Act
    export(save_solved_network(), file_name="handover")

    # Assert
    assert held == [["handover.nc.part"]]
    assert list(export_folder.rglob("*.part")) == []


@pytest.mark.parametrize(
    ("given", "written_as"),
    [
        ("handover", "handover.nc"),
        ("handover.nc", "handover.nc"),
        ("../2030: final", "_2030__final.nc"),
        ("..", "_.nc"),
    ],
)
def test_an_export_takes_the_user_s_file_name_made_safe_and_stays_in_the_folder(
    call_tool: CallTool,
    save_solved_network: Callable[..., str],
    export_folder: Path,
    export: Callable[..., Any],
    given: str,
    written_as: str,
) -> None:
    # Act
    ended = export(save_solved_network(), file_name=given)

    # Assert
    assert Path(ended["path"]) == export_folder / "aus" / written_as
    assert Path(ended["path"]).is_file()


def test_a_version_with_no_results_is_exported_with_its_inputs(
    save_solved_network: Callable[..., str], export: Callable[..., Any]
) -> None:
    # Arrange
    save_solved_network()
    unsolved = Project.get("aus").list_versions("grid")[0].version_id

    # Act
    ended = export(str(unsolved))

    # Assert
    assert ended["status"] == "succeeded"
    held = {
        group.name: list(group.static.index)
        for group in PyPSANetCDF().read(Path(ended["path"])).components
        if not group.empty
    }
    assert (held["Bus"], held["Generator"]) == (["north"], ["wind"])


def test_cancel_export_stops_an_export_that_has_not_ended(
    call_tool: CallTool,
    save_solved_network: Callable[..., str],
    export_folder: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    # Arrange
    monkeypatch.setattr(
        NetworkExports, "_submit_to_the_executor", lambda exports, submitted: submitted
    )
    started = _content(call_tool("export_network", {**_GRID, "version_id": save_solved_network()}))

    # Act
    cancelled = _content(call_tool("cancel_export", {"export_id": started["export_id"]}))
    again = _content(call_tool("cancel_export", {"export_id": started["export_id"]}))
    read = _content(call_tool("get_export", {"export_id": started["export_id"], "wait_seconds": 0}))

    # Assert
    assert (started["status"], cancelled["status"], again["status"]) == (
        "queued",
        "cancelled",
        "cancelled",
    )
    assert (read["status"], read["path"]) == ("cancelled", None)
    assert list(export_folder.rglob("*.*")) == []


def test_cancel_export_refuses_an_export_that_succeeded_and_keeps_its_file(
    call_tool: CallTool, save_solved_network: Callable[..., str], export: Callable[..., Any]
) -> None:
    # Arrange
    ended = export(save_solved_network())

    # Act
    result = call_tool("cancel_export", {"export_id": ended["export_id"]})

    # Assert
    assert result.is_error
    assert "cannot be cancelled" in _text(result)
    assert Path(ended["path"]).is_file()
