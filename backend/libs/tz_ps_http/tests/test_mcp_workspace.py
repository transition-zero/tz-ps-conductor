from __future__ import annotations

import ast
import atexit
import importlib.util
import json
import logging
import os
import socket
import subprocess
import sys
import time
from collections.abc import Callable
from dataclasses import replace
from pathlib import Path
from types import ModuleType
from typing import Any

import anyio
import pytest
from fastapi.testclient import TestClient
from mcp import Client
from mcp.types import TextResourceContents, Tool
from tz_ps_expressions import read_grammar
from tz_ps_http.app import build_app
from tz_ps_http.mcp import McpSettings, build_mcp_server, build_mcp_settings
from tz_ps_http.mcp.workspace import Workspace, write_workspace, write_workspace_or_warn
from tz_ps_models import Framework

from tz_ps_conductor.dependencies import ENV_VAR, clear_dependencies

_WRITE_SECONDS = 60


@pytest.fixture
def workspace(tmp_path: Path) -> Workspace:
    return Workspace(
        folder=tmp_path / "mcp-workspace", served_url_record=tmp_path / "served-url.json"
    )


@pytest.fixture
def written(mcp_settings: McpSettings, workspace: Workspace) -> Workspace:
    anyio.run(write_workspace, build_mcp_server(mcp_settings), workspace)
    return workspace


def _load_client(workspace: Workspace) -> ModuleType:
    spec = importlib.util.spec_from_file_location(
        "written_client", workspace.folder / "conductor" / "_client.py"
    )
    assert spec is not None
    assert spec.loader is not None
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    # The test process is not the script: its end must print no notes.
    atexit.unregister(module._write_notes)
    return module


def _read_function(workspace: Workspace, tool: str) -> ast.FunctionDef:
    module = ast.parse((workspace.folder / "conductor" / f"{tool}.py").read_text("utf-8"))
    [function] = [node for node in module.body if isinstance(node, ast.FunctionDef)]
    return function


def test_the_package_holds_a_function_for_each_tool_with_the_tool_s_description_and_arguments(
    written: Workspace, tools: dict[str, Tool]
) -> None:
    # Act
    functions = {name: _read_function(written, name) for name in tools}

    # Assert
    assert len(tools) > 30
    for name, tool in tools.items():
        function = functions[name]
        assert function.name == name
        assert (ast.get_docstring(function) or "").startswith((tool.description or "").strip())
        assert function.args.args == []
        assert {argument.arg for argument in function.args.kwonlyargs} == set(
            tool.input_schema.get("properties", {})
        )
    exported = (written.folder / "conductor" / "__init__.py").read_text("utf-8")
    assert [name for name in tools if f"import {name}\n" not in exported] == []


def test_a_required_argument_has_no_default_and_an_optional_one_defaults_to_none(
    written: Workspace, tools: dict[str, Tool]
) -> None:
    # Arrange
    required = set(tools["get_network"].input_schema["required"])

    # Act
    arguments = _read_function(written, "get_network").args

    # Assert
    defaults = {
        argument.arg: default
        for argument, default in zip(arguments.kwonlyargs, arguments.kw_defaults, strict=True)
    }
    assert required == {"project", "network"}
    assert [name for name in required if defaults[name] is not None] == []
    assert isinstance(defaults["version_id"], ast.Constant)
    assert defaults["version_id"].value is None


def test_the_package_parses_as_python_3_9_which_a_mac_s_own_python_is(written: Workspace) -> None:
    for file in (written.folder / "conductor").glob("*.py"):
        ast.parse(file.read_text("utf-8"), feature_version=(3, 9))


def test_the_docs_hold_each_reference_resource_as_the_server_serves_it(
    written: Workspace, mcp_settings: McpSettings
) -> None:
    # Arrange
    uris = [
        "conductor://frameworks/PyPSA/guide",
        "conductor://frameworks/PyPSA/methods",
        "conductor://frameworks/PyPSA/constraint-vocabulary",
        "conductor://frameworks/PyPSA/component-types",
        "conductor://frameworks/PyPSA/component-types/generators",
        "conductor://expressions/functions",
        "conductor://expressions/examples",
    ]

    async def read() -> list[Any]:
        async with Client(build_mcp_server(mcp_settings)) as client:
            served = []
            for uri in uris:
                [content] = (await client.read_resource(uri)).contents
                assert isinstance(content, TextResourceContents)
                served.append(json.loads(content.text))
            return served

    # Act
    files = [
        json.loads(
            (written.folder / "docs" / f"{uri.removeprefix('conductor://')}.json").read_text(
                "utf-8"
            )
        )
        for uri in uris
    ]

    # Assert
    assert files == anyio.run(read)
    assert (written.folder / "docs/expressions/grammar.txt").read_text("utf-8") == read_grammar()


def test_the_docs_hold_every_component_type_of_every_framework(written: Workspace) -> None:
    for name in Framework.list_framework_names():
        folder = written.folder / "docs" / "frameworks" / name / "component-types"
        assert {file.stem for file in folder.glob("*.json")} == {
            declared.url_token for declared in Framework.get(name).component_types
        }


def test_a_second_write_replaces_the_workspace_whole(
    written: Workspace, mcp_settings: McpSettings
) -> None:
    # Arrange
    stale = written.folder / "conductor" / "a_tool_that_left.py"
    stale.write_text("", encoding="utf-8")

    # Act
    anyio.run(write_workspace, build_mcp_server(mcp_settings), written)

    # Assert
    assert not stale.exists()
    assert (written.folder / "conductor" / "list_projects.py").is_file()
    assert not written.folder.with_name("mcp-workspace.tmp").exists()


def test_a_fault_in_the_write_is_logged_and_does_not_stop_the_server(
    mcp_settings: McpSettings,
    workspace: Workspace,
    monkeypatch: pytest.MonkeyPatch,
    caplog: pytest.LogCaptureFixture,
) -> None:
    # Arrange
    def build_no_module(tool: Tool) -> str:
        raise KeyError(tool.name)

    monkeypatch.setattr("tz_ps_http.mcp.workspace.build_tool_module", build_no_module)

    # Act
    with caplog.at_level(logging.WARNING):
        write_workspace_or_warn(build_mcp_server(mcp_settings), workspace)

    # Assert
    assert "was not written" in caplog.text
    assert not workspace.folder.exists()


def test_a_workspace_that_cannot_be_written_is_logged_and_does_not_raise(
    mcp_settings: McpSettings, tmp_path: Path, caplog: pytest.LogCaptureFixture
) -> None:
    # Arrange
    blocker = tmp_path / "a-file"
    blocker.write_text("", encoding="utf-8")
    unwritable = Workspace(folder=blocker / "mcp-workspace", served_url_record=tmp_path / "none")

    # Act
    with caplog.at_level(logging.WARNING):
        write_workspace_or_warn(build_mcp_server(mcp_settings), unwritable)

    # Assert
    assert "was not written" in caplog.text


@pytest.mark.parametrize(
    ("variable", "url", "record", "configured", "found"),
    [
        (
            "http://a/api/mcp",
            "http://b/api/mcp",
            "http://c",
            "http://d/api/mcp",
            "http://a/api/mcp",
        ),
        (None, "http://b/api/mcp", "http://c", "http://d/api/mcp", "http://b/api/mcp"),
        (None, None, "http://c/", "http://d/api/mcp", "http://c/api/mcp"),
        (None, None, None, "http://d/api/mcp", "http://d/api/mcp"),
    ],
)
def test_the_client_finds_the_server_by_variable_then_url_then_record_then_config(
    mcp_settings: McpSettings,
    workspace: Workspace,
    monkeypatch: pytest.MonkeyPatch,
    variable: str | None,
    url: str | None,
    record: str | None,
    configured: str | None,
    found: str,
) -> None:
    # Arrange
    placed = replace(workspace, url=url, configured_url=configured)
    anyio.run(write_workspace, build_mcp_server(mcp_settings), placed)
    if record is not None:
        placed.served_url_record.write_text(json.dumps({"url": record, "pid": 1}), "utf-8")
    monkeypatch.delenv("CONDUCTOR_MCP_URL", raising=False)
    if variable is not None:
        monkeypatch.setenv("CONDUCTOR_MCP_URL", variable)

    # Act
    client = _load_client(placed)

    # Assert
    assert client.get_url() == found


def test_the_client_says_to_start_conductor_when_nothing_names_a_server(
    written: Workspace, monkeypatch: pytest.MonkeyPatch
) -> None:
    # Arrange
    monkeypatch.delenv("CONDUCTOR_MCP_URL", raising=False)
    client = _load_client(written)

    # Act
    with pytest.raises(client.ServerNotFoundError) as raised:
        client.get_url()

    # Assert
    assert "start Conductor" in str(raised.value)


def test_the_client_prints_each_warning_and_detail_of_an_answer_when_the_script_ends(
    written: Workspace, capsys: pytest.CaptureFixture[str]
) -> None:
    # Arrange
    client = _load_client(written)
    answer = {
        "status": "succeeded",
        "warnings": [{"type": "non_finite", "detail": "3 values are not finite"}],
        "dropped_warnings": 2,
        "totals": {"dual_detail": "The problem holds integer variables"},
        "objective_detail": None,
        "rows": [{"name": "gas1", "warnings": ["capped"]}],
    }

    # Act
    client._add_notes("get_import", answer)
    client._add_notes("get_import", answer)
    client._write_notes()

    # Assert
    printed = capsys.readouterr()
    assert printed.out == ""
    assert printed.err.splitlines() == [
        "Conductor notes on what this script called:",
        '- get_import warning: {"type": "non_finite", "detail": "3 values are not finite"}',
        "- get_import dropped_warnings: 2",
        "- get_import dual_detail: The problem holds integer variables",
        "- get_import warning: capped",
    ]


def test_the_client_prints_no_notes_for_an_answer_that_holds_none(
    written: Workspace, capsys: pytest.CaptureFixture[str]
) -> None:
    # Arrange
    client = _load_client(written)

    # Act
    client._add_notes("list_projects", {"total": 0, "projects": [], "warnings": []})
    client._write_notes()

    # Assert
    assert capsys.readouterr().err == ""


def _free_port() -> int:
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as probe:
        probe.bind(("127.0.0.1", 0))
        return int(probe.getsockname()[1])


def _wait_for(is_done: Callable[[], bool]) -> None:
    deadline = time.monotonic() + _WRITE_SECONDS
    while not is_done():
        assert time.monotonic() < deadline
        time.sleep(0.05)


_SCRIPT = """
import json
import conductor

conductor.create_project(name="gb", description="made by a script")
listed = conductor.list_projects()
try:
    conductor.get_network(project="gb", network="absent")
except conductor.ToolRefusedError as refused:
    print(json.dumps({"projects": listed["projects"], "refusal": str(refused)}))
"""


def test_a_script_calls_the_server_s_tools_through_the_package_the_server_wrote(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    # Arrange
    root = tmp_path / "root"
    monkeypatch.setenv(
        ENV_VAR, json.dumps({"storage": {"root_path": str(root)}, "mcp": {"enabled": True}})
    )
    clear_dependencies()
    port = _free_port()
    folder = root / "mcp-workspace"

    # Act
    with TestClient(build_app(mcp_own_address=("127.0.0.1", port))):
        _wait_for(folder.is_dir)
        ran = subprocess.run(  # noqa: S603 - the interpreter running this test
            [sys.executable, "-c", _SCRIPT],
            env={
                **os.environ,
                "PYTHONPATH": str(folder),
                "CONDUCTOR_MCP_URL": f"http://127.0.0.1:{port}/api/mcp",
            },
            capture_output=True,
            text=True,
            timeout=_WRITE_SECONDS,
            check=False,
        )

    # Assert
    assert ran.returncode == 0, ran.stderr
    printed = json.loads(ran.stdout)
    assert [project["name"] for project in printed["projects"]] == ["gb"]
    assert "absent" in printed["refusal"]


def test_the_settings_put_the_workspace_in_the_storage_root_and_the_instructions_name_it(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    # Arrange
    root = tmp_path / "root"
    monkeypatch.setenv(
        ENV_VAR,
        json.dumps({"storage": {"root_path": str(root)}, "http_server": {"port": 8123}}),
    )
    clear_dependencies()

    # Act
    settings = build_mcp_settings()
    instructions = build_mcp_server(settings).instructions or ""

    # Assert
    assert settings.workspace is not None
    assert settings.workspace.folder == root.resolve() / "mcp-workspace"
    assert settings.workspace.url is None
    assert settings.workspace.configured_url == "http://127.0.0.1:8123/api/mcp"
    assert f"{settings.workspace.folder} holds a Python package, conductor" in instructions


def test_the_instructions_name_no_workspace_when_the_server_writes_none(
    mcp_settings: McpSettings,
) -> None:
    assert "Python package" not in (build_mcp_server(mcp_settings).instructions or "")


# Claude Code 2.1.312 gives a model this many characters of a server's instructions.
_CLAUDE_CODE_CHARACTERS = 4096


def test_claude_code_shows_the_workspace_and_the_rules_that_no_code_enforces(
    mcp_settings: McpSettings,
) -> None:
    # Arrange
    root = Path("/Users/a-modeller-with-a-long-name/tz-ps-conductor")
    settings = replace(
        mcp_settings,
        import_folder=root / "mcp-imports",
        export_folder=root / "mcp-exports",
        workspace=Workspace(folder=root / "mcp-workspace", served_url_record=root / "none"),
    )

    # Act
    shown = (build_mcp_server(settings).instructions or "")[:_CLAUDE_CODE_CHARACTERS]

    # Assert
    assert f"{root / 'mcp-workspace'} holds a Python package, conductor" in shown
    assert "conductor://expressions/examples" in shown
    assert f"export_series writes one attribute's series as a CSV into {root}" in shown
    assert "Never write a version_id in a reply to the user" in shown
    assert "Name a version to the user by its version_number and title" in shown
    assert "before you call one, tell the user what it discards and confirm." in shown
