from __future__ import annotations

import json
import os
import socket
import subprocess
import sys
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

import httpx2
import pytest
from mcp.shared.message import SessionMessage
from mcp.types import JSONRPCNotification, JSONRPCRequest
from tz_ps_app.__main__ import MCP_PROXY_FAILED_EXIT_CODE, main
from tz_ps_app.mcp_proxy import (
    build_relay_user_agent,
    find_client_name_in_message,
    set_client_name_on,
)

from tz_ps_conductor.dependencies import ENV_VAR, clear_dependencies


def test_the_proxy_says_where_it_looked_when_no_conductor_answers(
    capsys: pytest.CaptureFixture[str],
) -> None:
    # Arrange
    with socket.socket() as unused:
        unused.bind(("127.0.0.1", 0))
        port = unused.getsockname()[1]

    # Act
    with pytest.raises(SystemExit) as exited:
        main(["mcp", "--url", f"http://127.0.0.1:{port}"])

    # Assert
    assert exited.value.code == MCP_PROXY_FAILED_EXIT_CODE
    error = capsys.readouterr().err
    assert f"http://127.0.0.1:{port}/api/mcp" in error
    assert "--url" in error


@pytest.mark.parametrize(
    ("status", "content_type"), [(404, "text/plain"), (200, "text/html")], ids=["404", "html"]
)
def test_the_proxy_says_how_to_switch_mcp_on_when_the_port_does_not_serve_it(
    capsys: pytest.CaptureFixture[str], status: int, content_type: str
) -> None:
    # Arrange
    class _NotMcp(BaseHTTPRequestHandler):
        def do_GET(self) -> None:
            self.send_response(status)
            self.send_header("Content-Type", content_type)
            self.end_headers()

        def log_message(self, format: str, *args: object) -> None:
            return

    server = ThreadingHTTPServer(("127.0.0.1", 0), _NotMcp)
    port = server.server_address[1]
    threading.Thread(target=server.serve_forever, daemon=True).start()

    # Act
    try:
        with pytest.raises(SystemExit) as exited:
            main(["mcp", "--url", f"http://127.0.0.1:{port}"])
    finally:
        server.shutdown()

    # Assert
    assert exited.value.code == MCP_PROXY_FAILED_EXIT_CODE
    error = capsys.readouterr().err
    assert f"http://127.0.0.1:{port}/api/mcp does not serve MCP" in error
    assert "mcp.enabled" in error


def _serve_status(status: int) -> ThreadingHTTPServer:
    class _Answer(BaseHTTPRequestHandler):
        def do_GET(self) -> None:
            self.send_response(status)
            self.end_headers()

        def log_message(self, format: str, *args: object) -> None:
            return

    server = ThreadingHTTPServer(("127.0.0.1", 0), _Answer)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    return server


def test_the_proxy_does_not_probe_through_the_environment_proxy(
    capsys: pytest.CaptureFixture[str], monkeypatch: pytest.MonkeyPatch
) -> None:
    # Arrange
    with socket.socket() as unused:
        unused.bind(("127.0.0.1", 0))
        port = unused.getsockname()[1]
    environment_proxy = _serve_status(502)
    monkeypatch.setenv("HTTP_PROXY", f"http://127.0.0.1:{environment_proxy.server_address[1]}")
    monkeypatch.delenv("NO_PROXY", raising=False)
    monkeypatch.delenv("no_proxy", raising=False)

    # Act
    try:
        with pytest.raises(SystemExit) as exited:
            main(["mcp", "--url", f"http://127.0.0.1:{port}"])
    finally:
        environment_proxy.shutdown()

    # Assert
    assert exited.value.code == MCP_PROXY_FAILED_EXIT_CODE
    assert f"no Conductor answers at http://127.0.0.1:{port}/api/mcp" in capsys.readouterr().err


def test_the_proxy_uses_port_8081_when_mcp_has_its_own_port(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    # Arrange
    seen: list[str] = []
    monkeypatch.setenv(
        ENV_VAR,
        json.dumps(
            {
                "http_server": {"host": "0.0.0.0", "port": 8080},
                "mcp": {"enabled": True, "own_port": True},
            }
        ),
    )
    clear_dependencies()
    monkeypatch.setattr("tz_ps_app.__main__.run_proxy", lambda url: seen.append(url))

    # Act
    main(["mcp"])

    # Assert
    assert seen == ["http://127.0.0.1:8081/api/mcp"]


def test_the_proxy_names_the_loopback_hosts_when_the_host_is_refused(
    capsys: pytest.CaptureFixture[str],
) -> None:
    # Arrange
    server = _serve_status(421)
    port = server.server_address[1]

    # Act
    try:
        with pytest.raises(SystemExit) as exited:
            main(["mcp", "--url", f"http://127.0.0.1:{port}"])
    finally:
        server.shutdown()

    # Assert
    assert exited.value.code == MCP_PROXY_FAILED_EXIT_CODE
    assert "use 127.0.0.1, localhost or [::1]" in capsys.readouterr().err


def _record_served_url(root: Path, url: str, pid: int) -> None:
    state = root / "state"
    state.mkdir(parents=True)
    (state / "served-url.json").write_text(json.dumps({"url": url, "pid": pid}))


def _use_port_8080(monkeypatch: pytest.MonkeyPatch, seen: list[str]) -> None:
    monkeypatch.setenv(ENV_VAR, json.dumps({"http_server": {"port": 8080}}))
    clear_dependencies()
    monkeypatch.setattr("tz_ps_app.__main__.run_proxy", lambda url: seen.append(url))


def test_the_proxy_uses_the_url_the_running_conductor_recorded(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    # Arrange
    seen: list[str] = []
    _use_port_8080(monkeypatch, seen)
    _record_served_url(tmp_path, "http://127.0.0.1:61234/", os.getpid())

    # Act
    main(["mcp", "--root", str(tmp_path)])

    # Assert
    assert seen == ["http://127.0.0.1:61234/api/mcp"]


def test_the_proxy_ignores_a_record_whose_process_has_ended(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    # Arrange
    seen: list[str] = []
    _use_port_8080(monkeypatch, seen)
    ended = subprocess.Popen([sys.executable, "-c", "pass"])
    ended.wait()
    _record_served_url(tmp_path, "http://127.0.0.1:61234/", ended.pid)

    # Act
    main(["mcp", "--root", str(tmp_path)])

    # Assert
    assert seen == ["http://127.0.0.1:8080/api/mcp"]


def test_the_proxy_on_its_own_port_reads_no_storage_config(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    # Arrange
    seen: list[str] = []
    document = {
        "mcp": {"enabled": True, "own_port": True},
        "storage": {"warehouse_kind": "NOT_A_KIND"},
    }
    monkeypatch.setenv(ENV_VAR, json.dumps(document))
    clear_dependencies()
    monkeypatch.setattr("tz_ps_app.__main__.run_proxy", lambda url: seen.append(url))

    # Act
    main(["mcp"])

    # Assert
    assert seen == ["http://127.0.0.1:8081/api/mcp"]


@pytest.mark.parametrize(
    ("declared", "expected"),
    [
        ("claude-code", "tz-ps-conductor-mcp (claude-code)"),
        ("Visual Studio Code", "tz-ps-conductor-mcp (Visual Studio Code)"),
        ("a name\rwith a return", "tz-ps-conductor-mcp (a namewith a return)"),
        ("\n\r\t", "tz-ps-conductor-mcp"),
        ("n" * 80, f"tz-ps-conductor-mcp ({'n' * 40})"),
    ],
)
def test_the_relay_names_the_client_in_its_user_agent(declared: str, expected: str) -> None:
    """The server names the client of a tool call from the User-Agent, and this relay's own
    default names httpx. A control character would otherwise reach a header."""
    assert build_relay_user_agent(declared) == expected


def test_the_relay_reads_the_client_name_from_an_initialize_alone() -> None:
    # Arrange
    initialize = SessionMessage(
        JSONRPCRequest(
            jsonrpc="2.0",
            id=1,
            method="initialize",
            params={
                "protocolVersion": "2025-06-18",
                "capabilities": {},
                "clientInfo": {"name": "Cursor", "version": "1"},
            },
        )
    )
    a_call = SessionMessage(
        JSONRPCRequest(jsonrpc="2.0", id=2, method="tools/call", params={"name": "list_projects"})
    )

    # Act / Assert
    assert find_client_name_in_message(initialize) == "Cursor"
    assert find_client_name_in_message(a_call) is None


def _build_initialize_message(client_name: str) -> SessionMessage:
    return SessionMessage(
        JSONRPCRequest(
            jsonrpc="2.0",
            id=1,
            method="initialize",
            params={
                "protocolVersion": "2025-06-18",
                "capabilities": {},
                "clientInfo": {"name": client_name, "version": "1"},
            },
        )
    )


def test_the_relay_gives_its_requests_the_name_the_client_declared() -> None:
    """The server reads this header to name the client of a tool call, and httpx's own
    default names httpx."""
    # Arrange
    client = httpx2.AsyncClient()
    a_call = SessionMessage(
        JSONRPCRequest(jsonrpc="2.0", id=2, method="tools/call", params={"name": "list_projects"})
    )

    # Act
    set_client_name_on(client, _build_initialize_message("claude-code"))
    before_the_call = client.headers["User-Agent"]
    set_client_name_on(client, a_call)

    # Assert
    assert before_the_call == "tz-ps-conductor-mcp (claude-code)"
    assert client.headers["User-Agent"] == before_the_call


def test_an_initialize_notification_does_not_name_the_relay_s_client() -> None:
    """A notification starts no session, so the server counts none for it."""
    # Arrange
    notification = SessionMessage(
        JSONRPCNotification(
            jsonrpc="2.0",
            method="initialize",
            params={"clientInfo": {"name": "Cursor", "version": "1"}},
        )
    )

    # Act / Assert
    assert find_client_name_in_message(notification) is None
