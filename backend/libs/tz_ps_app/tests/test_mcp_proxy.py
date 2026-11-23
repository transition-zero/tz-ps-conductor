from __future__ import annotations

import socket
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

import pytest
from tz_ps_app.__main__ import MCP_PROXY_FAILED_EXIT_CODE, main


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


def test_the_proxy_refuses_a_port_that_does_not_serve_mcp(
    capsys: pytest.CaptureFixture[str],
) -> None:
    # Arrange
    class _MissingMcp(BaseHTTPRequestHandler):
        def do_GET(self) -> None:
            self.send_response(404)
            self.end_headers()

        def log_message(self, format: str, *args: object) -> None:
            return

    server = ThreadingHTTPServer(("127.0.0.1", 0), _MissingMcp)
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
    assert f"http://127.0.0.1:{port}/api/mcp" in error
    assert "--url" in error
