from __future__ import annotations

import json
import logging
import socket
from pathlib import Path

import httpx
import pytest
from fastapi.testclient import TestClient
from tz_ps_http.app import build_app
from tz_ps_http.mcp import config as mcp_settings
from tz_ps_http.mcp import is_mcp_on_its_own_port, is_mcp_served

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
        on_its_own_port = httpx.post(
            f"http://127.0.0.1:{port}/api/mcp",
            json=_INITIALIZE,
            headers=_ACCEPT,
            timeout=10,
        )

    # Assert
    assert on_the_api.status_code == 404
    assert capabilities.json()["mcp_server"]["is_available"] is True
    assert on_its_own_port.status_code == 200
    assert on_its_own_port.headers["content-type"].startswith("text/event-stream")


def test_mcp_on_a_port_already_taken_fails_start_up_naming_the_address(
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
        with pytest.raises(RuntimeError) as raised, TestClient(app):
            pass

    # Assert
    assert f"MCP could not listen on 127.0.0.1:{port}" in str(raised.value)


def _free_port() -> int:
    with socket.socket() as probe:
        probe.bind(("127.0.0.1", 0))
        port: int = probe.getsockname()[1]
        return port
