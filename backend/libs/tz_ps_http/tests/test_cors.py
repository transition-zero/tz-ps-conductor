from __future__ import annotations

from collections.abc import Sequence
from unittest.mock import MagicMock

from fastapi.testclient import TestClient
from tz_ps_datawarehouse import Warehouse
from tz_ps_http.app import build_app
from tz_ps_http.routes import get_runner_dependency, get_warehouse_dependency
from tz_ps_runner import Runner

_PAGES = "https://example.github.io"


def _client(warehouse: Warehouse, allowed_origins: Sequence[str] = ()) -> TestClient:
    app = build_app(allowed_origins=allowed_origins)
    app.dependency_overrides[get_runner_dependency] = lambda: MagicMock(spec=Runner)
    app.dependency_overrides[get_warehouse_dependency] = lambda: warehouse
    return TestClient(app)


def _preflight(client: TestClient, origin: str) -> dict[str, str]:
    response = client.options(
        "/api/projects",
        headers={
            "Origin": origin,
            "Access-Control-Request-Method": "POST",
            "Access-Control-Request-Headers": "content-type, idempotency-key",
        },
    )
    return dict(response.headers)


def test_no_origin_gets_cors_headers_by_default(warehouse: Warehouse) -> None:
    # Arrange
    client = _client(warehouse)

    # Act
    response = client.get("/api/projects", headers={"Origin": _PAGES})

    # Assert
    assert response.status_code == 200
    assert "access-control-allow-origin" not in response.headers


def test_a_listed_origin_gets_cors_headers(warehouse: Warehouse) -> None:
    # Arrange
    client = _client(warehouse, [_PAGES])

    # Act
    response = client.get("/api/projects", headers={"Origin": _PAGES})

    # Assert
    assert response.status_code == 200
    assert response.headers["access-control-allow-origin"] == _PAGES


def test_an_origin_the_list_does_not_name_gets_no_cors_headers(warehouse: Warehouse) -> None:
    # Arrange
    client = _client(warehouse, [_PAGES])

    # Act
    response = client.get("/api/projects", headers={"Origin": "https://elsewhere.example"})

    # Assert
    assert "access-control-allow-origin" not in response.headers


def test_a_listed_origin_may_post_with_an_idempotency_key(warehouse: Warehouse) -> None:
    # Arrange
    client = _client(warehouse, [_PAGES])

    # Act
    headers = _preflight(client, _PAGES)

    # Assert
    assert headers["access-control-allow-origin"] == _PAGES
    assert "POST" in headers["access-control-allow-methods"]
    assert "idempotency-key" in headers["access-control-allow-headers"].lower()
