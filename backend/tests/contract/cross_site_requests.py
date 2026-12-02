from __future__ import annotations

from collections.abc import Iterator
from pathlib import Path

import pytest
from fastapi.testclient import TestClient
from tz_ps_http.app import build_app
from tz_ps_http.config import HttpServerConfig
from tz_ps_http.cross_site import build_cross_site_policy
from tz_ps_http.mcp import McpSettings

_LOOPBACK = "http://127.0.0.1:8080"
_EVIL = {"Origin": "https://evil.example"}
_ALLOWED = "https://example.github.io"
_CONFIG = HttpServerConfig(host="127.0.0.1", allowed_origins=[_ALLOWED])


@pytest.fixture
def client() -> Iterator[TestClient]:
    app = build_app(allowed_origins=[_ALLOWED], cross_site=build_cross_site_policy(_CONFIG))
    with TestClient(app, base_url=_LOOPBACK) as client:
        yield client


def test_a_misdirected_host_is_refused_with_a_problem_document(client: TestClient) -> None:
    # Act
    response = client.get("/api/projects", headers={"Host": "evil.example"})

    # Assert
    assert response.status_code == 421
    assert response.headers["content-type"] == "application/problem+json"
    body = response.json()
    assert (body["type"], body["status"]) == ("/problems/misdirected-request", 421)
    assert body["instance"].startswith("urn:uuid:")


def test_a_write_from_another_site_is_refused_and_changes_nothing(client: TestClient) -> None:
    # Act
    refused = client.post("/api/projects", json={"name": "rebound"}, headers=_EVIL)
    listed = client.get("/api/projects")

    # Assert
    assert refused.status_code == 403
    assert refused.headers["content-type"] == "application/problem+json"
    body = refused.json()
    assert (body["type"], body["status"]) == ("/problems/cross-site-request", 403)
    assert body["instance"].startswith("urn:uuid:")
    assert listed.json()["items"] == []


def test_an_upload_from_another_site_is_refused_and_imports_nothing(
    client: TestClient,
) -> None:
    # Arrange
    assert client.post("/api/projects", json={"name": "acme"}).status_code == 201

    # Act
    refused = client.post(
        "/api/projects/acme/networks:import",
        params={"name": "uploaded", "format": "pypsa-netcdf"},
        files={"file": ("network.nc", b"not a network", "application/octet-stream")},
        headers=_EVIL,
    )
    networks = client.get("/api/projects/acme/networks")

    # Assert
    assert refused.status_code == 403
    assert networks.json()["items"] == []


@pytest.mark.parametrize(
    "headers",
    [
        {},
        {"Origin": "http://localhost:5173"},
        {"Origin": _ALLOWED},
        {"Sec-Fetch-Site": "same-origin"},
    ],
    ids=["no-origin", "vite-dev-server", "allowed-origin", "same-origin-fetch"],
)
def test_a_write_from_a_trusted_client_is_taken(
    client: TestClient, headers: dict[str, str]
) -> None:
    assert client.post("/api/projects", json={"name": "taken"}, headers=headers).status_code == 201


@pytest.mark.parametrize(
    "headers",
    [
        {"Origin": "null"},
        {"Sec-Fetch-Site": "cross-site"},
        {"Origin": "http://localhost.evil.example"},
        {"Origin": "http://127.0.0.1.evil.example"},
    ],
    ids=["null-origin", "cross-site-fetch", "localhost-prefix", "loopback-prefix"],
)
def test_a_write_from_an_untrusted_client_is_refused(
    client: TestClient, headers: dict[str, str]
) -> None:
    assert client.post("/api/projects", json={"name": "a"}, headers=headers).status_code == 403


def test_a_write_carrying_two_origins_is_refused(client: TestClient) -> None:
    # httpx joins a repeated header given as a mapping, so the pair is given as a list.
    response = client.post(
        "/api/projects",
        json={"name": "a"},
        headers=[("Origin", "http://localhost:5173"), ("Origin", "https://evil.example")],
    )

    assert response.status_code == 403


def test_a_preflight_from_an_allowed_origin_is_answered(client: TestClient) -> None:
    response = client.options(
        "/api/projects",
        headers={"Origin": _ALLOWED, "Access-Control-Request-Method": "POST"},
    )

    assert response.status_code == 200
    assert response.headers["access-control-allow-origin"] == _ALLOWED


def test_an_ipv6_loopback_host_is_answered(client: TestClient) -> None:
    assert client.get("/api/projects", headers={"Host": "[::1]:8080"}).status_code == 200


def test_the_mcp_endpoint_still_refuses_another_host_and_origin(tmp_path: Path) -> None:
    # Arrange
    app = build_app(
        mcp=McpSettings(import_folder=tmp_path, export_folder=tmp_path / "exports"),
        cross_site=build_cross_site_policy(_CONFIG),
    )

    # Act
    with TestClient(app, base_url=_LOOPBACK) as client:
        rebound = client.post("/api/mcp", json={}, headers={"Host": "evil.example"})
        cross_site = client.post("/api/mcp", json={}, headers=_EVIL)

    # Assert
    assert (rebound.status_code, cross_site.status_code) == (421, 403)


def test_the_mcp_endpoint_refuses_an_origin_only_the_api_trusts(tmp_path: Path) -> None:
    # Arrange
    app = build_app(
        mcp=McpSettings(import_folder=tmp_path, export_folder=tmp_path / "exports"),
        cross_site=build_cross_site_policy(_CONFIG),
    )

    # Act
    with TestClient(app, base_url=_LOOPBACK) as client:
        api = client.post("/api/projects", json={"name": "a"}, headers={"Origin": _ALLOWED})
        mcp = client.post("/api/mcp", json={}, headers={"Origin": _ALLOWED})

    # Assert
    assert (api.status_code, mcp.status_code) == (201, 403)


def test_the_mcp_endpoint_refuses_a_host_only_the_api_answers(tmp_path: Path) -> None:
    # Arrange
    config = HttpServerConfig(host="0.0.0.0", allowed_hosts=["conductor.example.com"])
    app = build_app(
        mcp=McpSettings(import_folder=tmp_path, export_folder=tmp_path / "exports"),
        cross_site=build_cross_site_policy(config),
    )
    host = {"Host": "conductor.example.com"}

    # Act
    with TestClient(app, base_url="http://conductor.example.com") as client:
        api = client.get("/api/projects", headers=host)
        mcp = client.post("/api/mcp", json={}, headers=host)

    # Assert
    assert (api.status_code, mcp.status_code) == (200, 421)
