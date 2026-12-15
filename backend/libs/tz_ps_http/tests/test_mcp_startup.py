from __future__ import annotations

import asyncio
import json
import logging
import socket
from pathlib import Path
from typing import Any

import anyio
import httpx2
import pytest
from fastapi.testclient import TestClient
from mcp import Client
from mcp.types import TextResourceContents
from pydantic import ValidationError
from tz_ps_http.app import build_app
from tz_ps_http.mcp import config as mcp_settings
from tz_ps_http.mcp import find_mcp_own_address, is_mcp_on_its_own_port, is_mcp_served
from tz_ps_http.mcp.chart_tools import CHART_VIEW_URI
from tz_ps_http.mcp.map_tools import build_map_view_uri

from tz_ps_conductor.dependencies import ENV_VAR, clear_dependencies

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
_LIST_TOOLS = {"jsonrpc": "2.0", "id": 2, "method": "tools/list", "params": {}}
_ACCEPT = {"accept": "application/json, text/event-stream"}


@pytest.mark.parametrize(
    ("host", "own_port", "on_the_api", "on_its_own_port"),
    [
        ("127.0.0.1", False, True, False),
        ("localhost", False, True, False),
        ("0.0.0.0", False, False, False),
        ("0.0.0.0", True, False, True),
        ("127.0.0.1", True, False, True),
    ],
)
def test_mcp_takes_its_own_port_only_when_the_config_asks(
    monkeypatch: pytest.MonkeyPatch,
    host: str,
    own_port: bool,
    on_the_api: bool,
    on_its_own_port: bool,
) -> None:
    # Arrange
    monkeypatch.setenv(ENV_VAR, json.dumps({"mcp": {"enabled": True, "own_port": own_port}}))
    clear_dependencies()

    # Act
    shares_the_api = is_mcp_served(host)
    own = is_mcp_on_its_own_port()

    # Assert
    assert shares_the_api is on_the_api
    assert own is on_its_own_port


@pytest.mark.parametrize(
    ("host", "own_port", "warns"),
    [("0.0.0.0", False, True), ("127.0.0.1", False, False), ("0.0.0.0", True, False)],
)
def test_mcp_enabled_on_a_host_that_is_not_loopback_is_logged_at_start_up(
    monkeypatch: pytest.MonkeyPatch,
    tmp_path: Path,
    caplog: pytest.LogCaptureFixture,
    host: str,
    own_port: bool,
    warns: bool,
) -> None:
    # Arrange
    config = {
        "storage": {"root_path": str(tmp_path / "root")},
        "http_server": {"host": host},
        "mcp": {"enabled": True, "own_port": own_port},
    }
    monkeypatch.setenv(ENV_VAR, json.dumps(config))
    clear_dependencies()
    # Logging is configured as the app starts, after which the package loggers do not
    # propagate to caplog's root handler.
    caplog.set_level(logging.WARNING, logger=mcp_settings.logger.name)
    mcp_settings.logger.addHandler(caplog.handler)

    # Act
    try:
        with TestClient(build_app(), base_url="http://127.0.0.1:8080"):
            pass
    finally:
        mcp_settings.logger.removeHandler(caplog.handler)

    # Assert
    assert (f"{host} is not a loopback host" in caplog.text) is warns


def test_mcp_on_its_own_port_answers_there_and_stays_off_the_api(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    # Arrange
    monkeypatch.setenv(
        ENV_VAR,
        json.dumps(
            {
                "storage": {"root_path": str(tmp_path / "root")},
                "mcp": {"enabled": True},
            }
        ),
    )
    clear_dependencies()
    port = _free_port()
    app = build_app(mcp_own_address=("127.0.0.1", port))

    # Act
    with TestClient(app, base_url="http://127.0.0.1:8080") as client:
        on_the_api = client.post("/api/mcp", json=_INITIALIZE, headers=_ACCEPT)
        capabilities = client.get("/api/capabilities")
        on_its_own_port = httpx2.post(
            f"http://127.0.0.1:{port}/api/mcp",
            json=_INITIALIZE,
            headers=_ACCEPT,
            timeout=10,
        )

    # Assert
    assert on_the_api.status_code == 404
    assert capabilities.json()["mcp_server"]["is_available"] is True
    assert f"on port {port}" in capabilities.json()["mcp_server"]["detail"]
    assert on_its_own_port.status_code == 200
    assert on_its_own_port.headers["content-type"].startswith("text/event-stream")
    assert not _is_listening(port)


def test_mcp_on_its_own_port_holds_the_views_the_app_was_given(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    # Arrange
    monkeypatch.setenv(
        ENV_VAR,
        json.dumps({"storage": {"root_path": str(tmp_path / "root")}, "mcp": {"enabled": True}}),
    )
    clear_dependencies()
    port = _free_port()
    view = "<!doctype html><title>view</title>"
    map_view = "<!doctype html><title>map</title>"
    app = build_app(mcp_own_address=("127.0.0.1", port), chart_view=view, map_view=map_view)

    async def read() -> Any:
        async with Client(f"http://127.0.0.1:{port}/api/mcp") as client:
            return [
                (await client.read_resource(uri)).contents
                for uri in (CHART_VIEW_URI, build_map_view_uri(map_view))
            ]

    # Act
    with TestClient(app, base_url="http://127.0.0.1:8080"):
        (held,), (held_map,) = anyio.run(read)

    # Assert
    assert isinstance(held, TextResourceContents)
    assert held.text == view
    assert isinstance(held_map, TextResourceContents)
    assert held_map.text == map_view


def test_mcp_on_its_own_port_stops_when_the_server_fails_after_start_up(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    # Arrange
    monkeypatch.setenv(
        ENV_VAR,
        json.dumps({"storage": {"root_path": str(tmp_path / "root")}, "mcp": {"enabled": True}}),
    )
    clear_dependencies()
    port = _free_port()
    app = build_app(mcp_own_address=("127.0.0.1", port))
    listened: list[bool] = []

    async def fail_while_serving() -> None:
        async with app.router.lifespan_context(app):
            listened.append(_is_listening(port))
            raise RuntimeError("the server failed")

    # Act
    with pytest.raises(RuntimeError, match="the server failed"):
        asyncio.run(fail_while_serving())

    # Assert
    assert listened == [True]
    assert not _is_listening(port)


def test_mcp_off_in_an_image_names_the_data_folder_config_as_the_remedy(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    # Arrange
    monkeypatch.setenv(
        ENV_VAR,
        json.dumps({"storage": {"root_path": str(tmp_path / "root")}, "mcp": {"own_port": True}}),
    )
    clear_dependencies()

    # Act
    with TestClient(build_app(), base_url="http://127.0.0.1:8080") as client:
        capability = client.get("/api/capabilities").json()["mcp_server"]

    # Assert
    assert capability["is_available"] is False
    assert "config.json in the data folder" in capability["detail"]


def test_mcp_on_a_port_already_taken_starts_the_server_without_it_naming_the_address(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    # Arrange
    monkeypatch.setenv(
        ENV_VAR,
        json.dumps({"storage": {"root_path": str(tmp_path / "root")}, "mcp": {"enabled": True}}),
    )
    clear_dependencies()
    with socket.socket() as taken:
        taken.bind(("127.0.0.1", 0))
        taken.listen()
        port = taken.getsockname()[1]
        app = build_app(mcp_own_address=("127.0.0.1", port))

        # Act
        with TestClient(app, base_url="http://127.0.0.1:8080") as client:
            projects = client.get("/api/projects")
            capability = client.get("/api/capabilities").json()["mcp_server"]

    # Assert
    assert projects.status_code == 200
    assert capability["is_available"] is False
    assert capability["reason"] == "invalid-config"
    assert f"MCP could not listen on 127.0.0.1:{port}" in capability["detail"]


def test_mcp_on_its_own_port_that_cannot_make_its_folder_starts_the_server_without_it(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    # Arrange
    root = tmp_path / "root"
    root.mkdir()
    (root / "mcp-imports").write_text("", encoding="utf-8")
    document = {"storage": {"root_path": str(root)}, "mcp": {"enabled": True, "own_port": True}}
    monkeypatch.setenv(ENV_VAR, json.dumps(document))
    clear_dependencies()
    app = build_app(mcp_own_address=("127.0.0.1", _free_port()))

    # Act
    with TestClient(app, base_url="http://127.0.0.1:8080") as client:
        capability = client.get("/api/capabilities").json()["mcp_server"]

    # Assert
    assert capability["is_available"] is False
    assert capability["reason"] == "invalid-config"
    assert "mcp-imports" in capability["detail"]


@pytest.mark.parametrize("own_port", [False, True])
def test_an_mcp_enabled_that_is_not_a_json_boolean_starts_the_server_without_mcp(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path, own_port: bool
) -> None:
    # Arrange
    document = {
        "storage": {"root_path": str(tmp_path / "root")},
        "mcp": {"enabled": "true", "own_port": own_port},
    }
    monkeypatch.setenv(ENV_VAR, json.dumps(document))
    clear_dependencies()

    # Act
    served = is_mcp_served("127.0.0.1") or is_mcp_on_its_own_port()
    app = build_app(serves_mcp=served, mcp_own_address=find_mcp_own_address())
    with TestClient(app, base_url="http://127.0.0.1:8080") as client:
        capability = client.get("/api/capabilities").json()["mcp_server"]

    # Assert
    assert served is False
    assert capability["is_available"] is False
    assert capability["reason"] == "invalid-config"
    assert "'mcp'" in capability["detail"]


def _is_listening(port: int) -> bool:
    try:
        # Windows retries a refused connect for about two seconds before it refuses, so a
        # shorter timeout raises TimeoutError for a closed port.
        socket.create_connection(("127.0.0.1", port), timeout=5).close()
    except ConnectionRefusedError:
        return False
    return True


def _free_port() -> int:
    with socket.socket() as probe:
        probe.bind(("127.0.0.1", 0))
        port: int = probe.getsockname()[1]
        return port


def test_a_response_cap_that_is_not_positive_is_refused() -> None:
    # Act
    with pytest.raises(ValidationError) as refused:
        mcp_settings.McpConfig(max_response_bytes=0)

    # Assert
    assert "max_response_bytes" in str(refused.value)


@pytest.mark.parametrize("value", ["yes", "true", "1", 1])
def test_mcp_enabled_refuses_a_value_that_is_not_a_json_boolean(value: object) -> None:
    # Act
    with pytest.raises(ValidationError) as refused:
        mcp_settings.McpConfig.model_validate({"enabled": value})

    # Assert
    assert "enabled" in str(refused.value)


@pytest.mark.parametrize(
    ("mcp", "serves_mcp", "expected"),
    [
        ({"enabled": True, "allow_deletes": True}, True, True),
        ({"enabled": True}, True, False),
        ({"enabled": False, "allow_deletes": True}, False, False),
    ],
)
def test_the_capability_says_if_an_agent_may_delete_only_while_mcp_is_served(
    monkeypatch: pytest.MonkeyPatch,
    tmp_path: Path,
    mcp: dict[str, bool],
    serves_mcp: bool,
    expected: bool,
) -> None:
    # Arrange
    document = {"storage": {"root_path": str(tmp_path / "root")}, "mcp": mcp}
    monkeypatch.setenv(ENV_VAR, json.dumps(document))
    clear_dependencies()

    # Act
    with TestClient(build_app(serves_mcp=serves_mcp), base_url="http://127.0.0.1:8080") as client:
        capability = client.get("/api/capabilities").json()["mcp_server"]
        listed = client.post("/api/mcp", json=_LIST_TOOLS, headers=_ACCEPT) if serves_mcp else None

    # Assert
    assert capability["allows_deletes"] is expected
    if listed is not None:
        assert ('"delete_network"' in listed.text) is expected


def test_mcp_on_its_own_port_says_that_an_agent_may_delete(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    # Arrange
    document = {
        "storage": {"root_path": str(tmp_path / "root")},
        "mcp": {"enabled": True, "own_port": True, "allow_deletes": True},
    }
    monkeypatch.setenv(ENV_VAR, json.dumps(document))
    clear_dependencies()
    app = build_app(mcp_own_address=("127.0.0.1", _free_port()))

    # Act
    with TestClient(app, base_url="http://127.0.0.1:8080") as client:
        capability = client.get("/api/capabilities").json()["mcp_server"]

    # Assert
    assert capability["allows_deletes"] is True


def test_an_allow_deletes_that_is_not_a_json_boolean_starts_the_server_without_mcp(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    # Arrange
    document = {
        "storage": {"root_path": str(tmp_path / "root")},
        "mcp": {"enabled": True, "allow_deletes": "true"},
    }
    monkeypatch.setenv(ENV_VAR, json.dumps(document))
    clear_dependencies()

    # Act
    served = is_mcp_served("127.0.0.1")
    with TestClient(build_app(serves_mcp=served), base_url="http://127.0.0.1:8080") as client:
        capability = client.get("/api/capabilities").json()["mcp_server"]

    # Assert
    assert served is False
    assert capability["reason"] == "invalid-config"
    assert capability["allows_deletes"] is False
