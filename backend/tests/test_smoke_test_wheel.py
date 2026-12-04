"""Loaded by file path because ci_scripts is not part of the installed package
(see test_python_versions.py for the same pattern)."""

from __future__ import annotations

import http.server
import importlib.util
import json
import subprocess
import sys
import threading
from pathlib import Path
from types import ModuleType
from typing import Any

import pytest


def _load_smoke_test_wheel() -> ModuleType:
    path = Path(__file__).parents[1] / "ci_scripts" / "smoke_test_wheel.py"
    spec = importlib.util.spec_from_file_location("smoke_test_wheel", path)
    assert spec is not None and spec.loader is not None
    module = importlib.util.module_from_spec(spec)
    sys.modules[spec.name] = module
    spec.loader.exec_module(module)
    return module


smoke = _load_smoke_test_wheel()


def test_a_stalled_install_fails_the_smoke_test(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    # Arrange
    (tmp_path / "tz_ps_conductor-0.1.0-py3-none-any.whl").touch()
    calls: list[dict[str, Any]] = []

    def stall(args: list[str], **kwargs: Any) -> None:
        calls.append(kwargs)
        raise subprocess.TimeoutExpired(args, kwargs.get("timeout") or 0)

    monkeypatch.setattr(smoke.venv, "create", lambda *args, **kwargs: None)
    monkeypatch.setattr(smoke.subprocess, "run", stall)

    # Act
    status = smoke.main([str(tmp_path)])

    # Assert
    assert status == 1
    assert calls and calls[0].get("timeout") is not None
    assert "timed out" in capsys.readouterr().err


class _Server:
    def poll(self) -> None:
        return None


def _serve(routes: dict[str, tuple[str, str]]) -> http.server.HTTPServer:
    class Handler(http.server.BaseHTTPRequestHandler):
        def do_GET(self) -> None:
            self._answer()

        def do_POST(self) -> None:
            request = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
            if self.path == "/api/mcp" and request.get("method") != "initialize":
                self.send_error(400)
                return
            self._answer()

        def _answer(self) -> None:
            if self.path not in routes:
                self.send_error(404)
                return
            content_type, body = routes[self.path]
            self.send_response(200)
            self.send_header("Content-Type", content_type)
            self.end_headers()
            self.wfile.write(body.encode())

        def log_message(self, format: str, *args: Any) -> None:
            pass

    server = http.server.HTTPServer(("127.0.0.1", 0), Handler)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    return server


@pytest.mark.parametrize("served_version", ["1.2.4.dev20261001", "1.2.3"])
def test_the_smoke_test_checks_the_version_the_wheel_serves(
    served_version: str, capsys: pytest.CaptureFixture[str]
) -> None:
    # Arrange
    routes = {
        "/": ("text/html", "<html></html>"),
        "/api/projects": ("application/json", '{"items": []}'),
        "/api/version": (
            "application/json",
            json.dumps({"version": served_version, "channel": "nightly"}),
        ),
        "/api/mcp": _MCP_INITIALIZED,
    }
    server = _serve(routes)
    url = f"http://127.0.0.1:{server.server_port}"

    # Act
    try:
        outcome = _check(url, "1.2.4.dev20261001")
    finally:
        server.shutdown()

    # Assert
    assert (outcome is None) == (served_version == "1.2.4.dev20261001")
    assert outcome is None or served_version in str(outcome)


_MCP_INITIALIZED = (
    "text/event-stream",
    'event: message\ndata: {"jsonrpc": "2.0", "id": 1, "result": {"serverInfo": {}}}\n\n',
)


_MCP_WRONG_ID = (
    "text/event-stream",
    'event: message\ndata: {"jsonrpc": "2.0", "id": 2, "result": {"serverInfo": {}}}\n\n',
)
_MCP_ERROR_NAMING_SERVER_INFO = (
    "application/json",
    '{"jsonrpc": "2.0", "id": 1, "error": {"code": -1, "message": "no \\"serverInfo\\""}}',
)


@pytest.mark.parametrize(
    ("answer", "serves_mcp"),
    [
        (_MCP_INITIALIZED, True),
        (("application/json", '{"jsonrpc": "2.0", "id": 1, "result": {"serverInfo": {}}}'), True),
        (None, False),
        (_MCP_WRONG_ID, False),
        (_MCP_ERROR_NAMING_SERVER_INFO, False),
    ],
)
def test_the_smoke_test_checks_mcp_answers(
    answer: tuple[str, str] | None, serves_mcp: bool
) -> None:
    # Arrange
    routes = {
        "/": ("text/html", "<html></html>"),
        "/api/projects": ("application/json", '{"items": []}'),
        "/api/version": ("application/json", '{"version": "1.2.3", "channel": "stable"}'),
    }
    if answer is not None:
        routes["/api/mcp"] = answer
    server = _serve(routes)

    # Act
    try:
        outcome = _check(f"http://127.0.0.1:{server.server_port}", "1.2.3")
    finally:
        server.shutdown()

    # Assert
    assert (outcome is None) == serves_mcp
    assert outcome is None or "/api/mcp" in str(outcome)


def _check(url: str, version: str) -> Exception | None:
    try:
        smoke._check_server(_Server(), url, version)
    except smoke.SmokeTestError as error:
        failure: Exception = error
        return failure
    return None
