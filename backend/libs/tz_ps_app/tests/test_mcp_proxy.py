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
