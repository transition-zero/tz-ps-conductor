from __future__ import annotations

from fastapi.testclient import TestClient
from tz_ps_http.app import build_app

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


def test_mcp_answers_on_its_path_and_leaves_the_api_in_place() -> None:
    # Arrange
    with TestClient(build_app(serves_mcp=True), base_url=_LOOPBACK) as client:
        # Act
        opened = client.post("/api/mcp", json=_INITIALIZE, headers={"accept": _ACCEPT})
        projects = client.get("/api/projects")
        refused_method = client.delete("/api/projects")

    # Assert
    assert opened.status_code == 200, opened.text
    assert opened.headers["content-type"].startswith("application/json")
    assert "content-encoding" not in opened.headers
    assert opened.json()["result"]["serverInfo"]["name"] == "TZ Power System Conductor"
    assert projects.status_code == 200
    assert refused_method.status_code == 405


def test_mcp_is_absent_from_an_app_that_does_not_serve_it() -> None:
    with TestClient(build_app(), base_url=_LOOPBACK) as client:
        response = client.post("/api/mcp", json=_INITIALIZE, headers={"accept": _ACCEPT})
        capabilities = client.get("/api/capabilities")

    assert response.status_code == 404
    mcp_server = capabilities.json()["mcp_server"]
    assert mcp_server["is_available"] is False
    assert mcp_server["reason"] == "configured"


def test_mcp_is_available_when_the_app_serves_it() -> None:
    with TestClient(build_app(serves_mcp=True), base_url=_LOOPBACK) as client:
        capabilities = client.get("/api/capabilities")

    assert capabilities.json()["mcp_server"]["is_available"] is True


def test_a_loopback_request_without_a_port_is_accepted() -> None:
    with TestClient(build_app(serves_mcp=True), base_url="http://localhost") as client:
        response = client.post("/api/mcp", json=_INITIALIZE, headers={"accept": _ACCEPT})

    assert response.status_code == 200, response.text


def test_a_request_from_a_foreign_origin_is_refused() -> None:
    with TestClient(build_app(serves_mcp=True), base_url=_LOOPBACK) as client:
        response = client.post(
            "/api/mcp",
            json=_INITIALIZE,
            headers={"accept": _ACCEPT, "origin": "http://evil.example"},
        )

    assert response.status_code == 403
