from __future__ import annotations

import importlib
import json
import re
import shutil
from collections.abc import Callable
from dataclasses import replace
from pathlib import Path
from typing import Any

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from tz_ps_http.app import build_app
from tz_ps_http.mcp import (
    EXPORT_FOLDER_NAME,
    IMPORT_FOLDER_NAME,
    McpSettings,
)
from tz_ps_http.mcp import server as mcp_server
from tz_ps_models import Framework, NetworkModel
from tz_ps_testing.paths import BACKEND

from tz_ps_conductor import Project
from tz_ps_conductor.dependencies import (
    ENV_VAR,
    clear_dependencies,
    discover_frameworks,
    get_import_store,
)

_INITIALIZE = {
    "jsonrpc": "2.0",
    "id": 1,
    "method": "initialize",
    "params": {
        "protocolVersion": "2025-03-26",
        "capabilities": {},
        "clientInfo": {"name": "test", "version": "0"},
    },
}
_ACCEPT = "application/json, text/event-stream"
_LOOPBACK = "http://127.0.0.1:8080"
_SETTINGS = McpSettings(import_folder=Path("mcp-imports"), export_folder=Path("mcp-exports"))
# By import, because the package's own ``app`` attribute is the FastAPI app, not this module.
_APP_MODULE = importlib.import_module("tz_ps_http.app")


def test_mcp_answers_on_its_path_and_leaves_the_api_in_place() -> None:
    # Arrange
    with TestClient(build_app(mcp=_SETTINGS), base_url=_LOOPBACK) as client:
        # Act
        opened = client.post("/api/mcp", json=_INITIALIZE, headers={"accept": _ACCEPT})
        projects = client.get("/api/projects")
        refused_method = client.delete("/api/projects")

    # Assert
    assert opened.status_code == 200, opened.text
    assert opened.headers["content-type"].startswith("text/event-stream")
    assert "content-encoding" not in opened.headers
    assert _read_event_data(opened.text)["result"]["serverInfo"]["name"] == (
        "TZ Power System Conductor"
    )
    assert projects.status_code == 200
    assert refused_method.status_code == 405


def test_a_version_an_mcp_tool_saves_names_the_request_that_wrote_it(
    register_stub_framework: Callable[[str], Framework],
) -> None:
    # Arrange
    register_stub_framework("PyPSA")
    with TestClient(build_app(mcp=_SETTINGS), base_url=_LOOPBACK) as client:
        _call_tool(client, "create_project", {"name": "iberia"})

        # Act
        created = _call_tool(
            client,
            "create_network",
            {"project": "iberia", "name": "zonal", "framework": "PyPSA"},
        )

    # Assert
    version = Project.get("iberia").get_network_record("zonal").version
    assert re.fullmatch(r"request urn:uuid:[0-9a-f-]{36}", version.description), created


def test_an_import_an_mcp_tool_submits_names_the_request_that_wrote_it(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    # Arrange
    discover_frameworks()
    monkeypatch.setattr(mcp_server, "get_import_executor", _HeldImports)
    shutil.copyfile(BACKEND / "tests" / "fixtures" / "example_3.nc", tmp_path / "baseline.nc")
    settings = McpSettings(import_folder=tmp_path, export_folder=tmp_path / "exports")
    with TestClient(build_app(mcp=settings), base_url=_LOOPBACK) as client:
        _call_tool(client, "create_project", {"name": "iberia"})

        # Act
        started = _call_tool(
            client,
            "import_network_file",
            {"project": "iberia", "name": "baseline", "path": "baseline.nc", "framework": "PyPSA"},
        )

    # Assert
    request = get_import_store().get(started["import_id"]).request
    assert re.fullmatch(r"request urn:uuid:[0-9a-f-]{36}", request.description or ""), request


class _HeldImports:
    """An executor that takes every import and runs none."""

    def submit_import(self, import_id: str) -> None: ...

    def cancel_import(self, import_id: str) -> None: ...


def test_create_network_takes_any_framework_the_server_registers(
    register_stub_framework: Callable[[str], Framework],
) -> None:
    # Arrange
    register_stub_framework("Stubbed")
    with TestClient(build_app(mcp=_SETTINGS), base_url=_LOOPBACK) as client:
        _call_tool(client, "create_project", {"name": "iberia"})

        # Act
        created = _call_tool(
            client,
            "create_network",
            {"project": "iberia", "name": "zonal", "framework": "Stubbed"},
        )

    # Assert
    assert created["framework"].casefold() == "stubbed"


def test_a_tool_refuses_a_network_that_needs_a_feature_the_server_lacks_by_name(
    register_stub_framework: Callable[[str], Framework], monkeypatch: pytest.MonkeyPatch
) -> None:
    # Arrange
    register_stub_framework("Stubbed")
    with TestClient(build_app(mcp=_SETTINGS), base_url=_LOOPBACK) as client:
        _call_tool(client, "create_project", {"name": "iberia"})
        with monkeypatch.context() as newer_build:
            newer_build.setattr(NetworkModel, "requires", property(lambda self: ("attachments",)))
            _call_tool(
                client,
                "create_network",
                {"project": "iberia", "name": "zonal", "framework": "Stubbed"},
            )

        # Act
        refused = _read_tool_result(
            client, "copy_network", {"project": "iberia", "name": "zonal", "to_name": "copy"}
        )

    # Assert
    assert refused["isError"], refused
    [content] = refused["content"]
    assert (
        "network 'iberia/zonal' needs the feature 'attachments', which this version of "
        "Conductor does not have"
    ) in content["text"]


def _call_tool(client: TestClient, name: str, arguments: dict[str, Any]) -> Any:
    result = _read_tool_result(client, name, arguments)
    assert not result["isError"], result
    return result["structuredContent"]


def _read_tool_result(client: TestClient, name: str, arguments: dict[str, Any]) -> Any:
    response = client.post(
        "/api/mcp",
        json={
            "jsonrpc": "2.0",
            "id": 2,
            "method": "tools/call",
            "params": {"name": name, "arguments": arguments},
        },
        headers={"accept": _ACCEPT},
    )
    assert response.status_code == 200, response.text
    return _read_event_data(response.text)["result"]


def _read_event_data(stream: str) -> Any:
    [data] = [
        line.removeprefix("data:").strip()
        for line in stream.splitlines()
        if line.startswith("data:")
    ]
    return json.loads(data)


def test_mcp_is_absent_from_an_app_that_does_not_serve_it() -> None:
    with TestClient(build_app(), base_url=_LOOPBACK) as client:
        response = client.post("/api/mcp", json=_INITIALIZE, headers={"accept": _ACCEPT})
        capabilities = client.get("/api/capabilities")

    assert response.status_code == 404
    mcp_server = capabilities.json()["mcp_server"]
    assert mcp_server["is_available"] is False
    assert mcp_server["reason"] == "configured"


def test_mcp_is_available_when_the_app_serves_it() -> None:
    with TestClient(build_app(mcp=_SETTINGS), base_url=_LOOPBACK) as client:
        capabilities = client.get("/api/capabilities")

    assert capabilities.json()["mcp_server"]["is_available"] is True


def test_serving_mcp_reads_its_folder_from_the_config(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    # Arrange
    root = tmp_path / "root"
    named = tmp_path / "inbox"
    seen: list[McpSettings] = []

    def capture(settings: McpSettings) -> None:
        seen.append(settings)
        raise RuntimeError("stop")

    monkeypatch.setattr(_APP_MODULE, "build_mcp_app", capture)

    def use(document: dict[str, object]) -> None:
        monkeypatch.setenv(ENV_VAR, json.dumps(document))
        clear_dependencies()

    # Act
    use(
        {
            "storage": {"root_path": str(root)},
            "mcp": {"import_folder": str(named)},
        }
    )
    with pytest.raises(RuntimeError, match="stop"):
        build_app(serves_mcp=True)

    # Assert
    assert seen[-1] == McpSettings(import_folder=named, export_folder=root / EXPORT_FOLDER_NAME)

    # Act
    use({"storage": {"root_path": str(root)}})
    with pytest.raises(RuntimeError, match="stop"):
        build_app(serves_mcp=True)

    # Assert
    assert seen[-1] == McpSettings(
        import_folder=root / IMPORT_FOLDER_NAME, export_folder=root / EXPORT_FOLDER_NAME
    )


def test_serving_mcp_takes_the_views_it_is_given_not_ones_from_the_config(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    # Arrange
    seen: list[McpSettings] = []

    def capture(settings: McpSettings) -> None:
        seen.append(settings)
        raise RuntimeError("stop")

    monkeypatch.setattr(_APP_MODULE, "build_mcp_app", capture)
    monkeypatch.setenv(ENV_VAR, json.dumps({"storage": {"root_path": str(tmp_path)}}))
    clear_dependencies()

    # Act
    with pytest.raises(RuntimeError, match="stop"):
        build_app(serves_mcp=True, chart_view="<title>view</title>", map_view="<title>map</title>")
    with pytest.raises(RuntimeError, match="stop"):
        build_app(serves_mcp=True)

    # Assert
    assert [settings.chart_view for settings in seen] == ["<title>view</title>", None]
    assert [settings.map_view for settings in seen] == ["<title>map</title>", None]


def test_a_chart_view_given_beside_mcp_settings_takes_the_place_of_their_own(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    # Arrange
    seen: list[McpSettings] = []

    def capture(settings: McpSettings) -> None:
        seen.append(settings)
        raise RuntimeError("stop")

    monkeypatch.setattr(_APP_MODULE, "build_mcp_app", capture)
    held = replace(_SETTINGS, chart_view="<title>held</title>")

    # Act
    with pytest.raises(RuntimeError, match="stop"):
        build_app(mcp=_SETTINGS, chart_view="<title>view</title>")
    with pytest.raises(RuntimeError, match="stop"):
        build_app(mcp=held, chart_view="<title>view</title>")
    with pytest.raises(RuntimeError, match="stop"):
        build_app(mcp=held)

    # Assert
    assert [settings.chart_view for settings in seen] == [
        "<title>view</title>",
        "<title>view</title>",
        "<title>held</title>",
    ]


def test_a_map_view_given_beside_mcp_settings_takes_the_place_of_their_own(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    # Arrange
    seen: list[McpSettings] = []

    def capture(settings: McpSettings) -> None:
        seen.append(settings)
        raise RuntimeError("stop")

    monkeypatch.setattr(_APP_MODULE, "build_mcp_app", capture)
    held = replace(_SETTINGS, map_view="<title>held</title>", chart_view="<title>chart</title>")

    # Act
    with pytest.raises(RuntimeError, match="stop"):
        build_app(mcp=_SETTINGS, map_view="<title>view</title>")
    with pytest.raises(RuntimeError, match="stop"):
        build_app(mcp=held, map_view="<title>view</title>")
    with pytest.raises(RuntimeError, match="stop"):
        build_app(mcp=held)

    # Assert
    assert [settings.map_view for settings in seen] == [
        "<title>view</title>",
        "<title>view</title>",
        "<title>held</title>",
    ]
    assert [settings.chart_view for settings in seen] == [None, "<title>chart</title>"] + [
        "<title>chart</title>"
    ]


def test_serving_mcp_reads_its_response_cap_from_the_config(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    # Arrange
    seen: list[McpSettings] = []

    def capture(settings: McpSettings) -> None:
        seen.append(settings)
        raise RuntimeError("stop")

    monkeypatch.setattr(_APP_MODULE, "build_mcp_app", capture)
    document = {
        "storage": {"root_path": str(tmp_path / "root")},
        "mcp": {"max_response_bytes": 20_000},
    }
    monkeypatch.setenv(ENV_VAR, json.dumps(document))
    clear_dependencies()

    # Act
    with pytest.raises(RuntimeError, match="stop"):
        build_app(serves_mcp=True)

    # Assert
    assert seen[-1].max_response_bytes == 20_000


def test_serving_mcp_creates_the_default_import_folder_but_not_a_configured_one(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    # Arrange
    root = tmp_path / "root"
    named = tmp_path / "inbox"
    monkeypatch.setattr(_APP_MODULE, "build_mcp_app", _stop)

    def serve(document: dict[str, object]) -> None:
        monkeypatch.setenv(ENV_VAR, json.dumps(document))
        clear_dependencies()
        with pytest.raises(RuntimeError, match="stop"):
            build_app(serves_mcp=True)

    # Act
    serve({"storage": {"root_path": str(root)}, "mcp": {"import_folder": str(named)}})
    serve({"storage": {"root_path": str(root)}})

    # Assert
    assert not named.exists()
    assert (root / IMPORT_FOLDER_NAME).is_dir()


def test_a_file_in_the_default_import_folder_s_place_turns_mcp_off(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    # Arrange
    root = tmp_path / "root"
    root.mkdir()
    (root / IMPORT_FOLDER_NAME).write_text("", encoding="utf-8")
    monkeypatch.setenv(ENV_VAR, json.dumps({"storage": {"root_path": str(root)}}))
    clear_dependencies()

    # Act
    capability = _read_mcp_capability(build_app(serves_mcp=True))

    # Assert
    assert capability["reason"] == "invalid-config"
    assert IMPORT_FOLDER_NAME in capability["detail"]


def _stop(settings: McpSettings) -> None:
    raise RuntimeError("stop")


@pytest.mark.parametrize("folder", ["imports", "imports/inbox", "."])
def test_an_import_folder_that_overlaps_the_staged_uploads_turns_mcp_off(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path, folder: str
) -> None:
    # Arrange
    root = tmp_path / "root"
    document = {
        "storage": {"root_path": str(root)},
        "mcp": {"import_folder": str(root / folder)},
    }
    monkeypatch.setenv(ENV_VAR, json.dumps(document))
    clear_dependencies()

    # Act
    capability = _read_mcp_capability(build_app(serves_mcp=True))

    # Assert
    assert capability["reason"] == "invalid-config"
    assert str((root / "imports").resolve()) in capability["detail"]


def test_a_default_import_folder_linked_to_the_staged_uploads_turns_mcp_off(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    # Arrange
    root = tmp_path / "root"
    (root / "imports").mkdir(parents=True)
    (root / IMPORT_FOLDER_NAME).symlink_to(root / "imports", target_is_directory=True)
    monkeypatch.setenv(ENV_VAR, json.dumps({"storage": {"root_path": str(root)}}))
    clear_dependencies()

    # Act
    capability = _read_mcp_capability(build_app(serves_mcp=True))

    # Assert
    assert capability["reason"] == "invalid-config"
    assert str((root / "imports").resolve()) in capability["detail"]


def test_serving_mcp_creates_the_default_export_folder_but_not_a_configured_one(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    # Arrange
    root = tmp_path / "root"
    named = tmp_path / "outbox"
    monkeypatch.setattr(_APP_MODULE, "build_mcp_app", _stop)

    def serve(document: dict[str, object]) -> None:
        monkeypatch.setenv(ENV_VAR, json.dumps(document))
        clear_dependencies()
        with pytest.raises(RuntimeError, match="stop"):
            build_app(serves_mcp=True)

    # Act
    serve({"storage": {"root_path": str(root)}, "mcp": {"export_folder": str(named)}})
    created_by_then = (root / EXPORT_FOLDER_NAME).exists()
    serve({"storage": {"root_path": str(root)}})

    # Assert
    assert not named.exists()
    assert not created_by_then
    assert (root / EXPORT_FOLDER_NAME).is_dir()


@pytest.mark.parametrize("folder", ["imports", "imports/out", IMPORT_FOLDER_NAME, "."])
def test_an_export_folder_that_overlaps_a_folder_the_server_reads_turns_mcp_off(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path, folder: str
) -> None:
    # Arrange
    root = tmp_path / "root"
    document = {
        "storage": {"root_path": str(root)},
        "mcp": {"export_folder": str(root / folder)},
    }
    monkeypatch.setenv(ENV_VAR, json.dumps(document))
    clear_dependencies()

    # Act
    capability = _read_mcp_capability(build_app(serves_mcp=True))

    # Assert
    assert capability["reason"] == "invalid-config"
    assert "mcp.export_folder" in capability["detail"]


def test_serving_mcp_removes_the_part_file_an_unfinished_export_left(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    # Arrange
    root = tmp_path / "root"
    exports = root / EXPORT_FOLDER_NAME / "aus"
    exports.mkdir(parents=True)
    (exports / "grid-v1-1.nc.part").write_bytes(b"half")
    (exports / "grid-v1-0.nc").write_bytes(b"whole")
    monkeypatch.setattr(_APP_MODULE, "build_mcp_app", _stop)
    monkeypatch.setenv(ENV_VAR, json.dumps({"storage": {"root_path": str(root)}}))
    clear_dependencies()

    # Act
    with pytest.raises(RuntimeError, match="stop"):
        build_app(serves_mcp=True)

    # Assert
    assert [held.name for held in exports.iterdir()] == ["grid-v1-0.nc"]


def test_a_loopback_request_without_a_port_is_accepted() -> None:
    with TestClient(build_app(mcp=_SETTINGS), base_url="http://localhost") as client:
        response = client.post("/api/mcp", json=_INITIALIZE, headers={"accept": _ACCEPT})

    assert response.status_code == 200, response.text


def test_a_request_from_a_foreign_origin_is_refused() -> None:
    with TestClient(build_app(mcp=_SETTINGS), base_url=_LOOPBACK) as client:
        response = client.post(
            "/api/mcp",
            json=_INITIALIZE,
            headers={"accept": _ACCEPT, "origin": "http://evil.example"},
        )

    assert response.status_code == 403


def _read_mcp_capability(app: FastAPI) -> dict[str, Any]:
    with TestClient(app, base_url=_LOOPBACK) as client:
        response = client.post("/api/mcp", json=_INITIALIZE, headers={"accept": _ACCEPT})
        capability: dict[str, Any] = client.get("/api/capabilities").json()["mcp_server"]
    assert response.status_code == 404
    assert capability["is_available"] is False
    return capability
