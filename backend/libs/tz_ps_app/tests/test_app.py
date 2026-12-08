from __future__ import annotations

from pathlib import Path
from typing import Any

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from tz_ps_app import app as app_module
from tz_ps_app import build_app
from tz_ps_http import build_app as build_api_app

_INDEX_HTML = "<!doctype html><title>Conductor</title>"
_ASSET_JS = "console.log('asset');"
_FAVICON_SVG = "<svg xmlns='http://www.w3.org/2000/svg'/>"
_NOTICES_TXT = "Third-party notices for the Conductor web interface"


@pytest.fixture
def built_client(tmp_path: Path) -> TestClient:
    static_dir = tmp_path / "static"
    (static_dir / "assets").mkdir(parents=True)
    (static_dir / "index.html").write_text(_INDEX_HTML, encoding="utf-8")
    (static_dir / "favicon.svg").write_text(_FAVICON_SVG, encoding="utf-8")
    (static_dir / "THIRD_PARTY_NOTICES.txt").write_text(_NOTICES_TXT, encoding="utf-8")
    (static_dir / "assets" / "x.js").write_text(_ASSET_JS, encoding="utf-8")
    return TestClient(build_app(static_dir=static_dir))


@pytest.fixture
def unbuilt_client(tmp_path: Path) -> TestClient:
    static_dir = tmp_path / "static"
    static_dir.mkdir()
    return TestClient(build_app(static_dir=static_dir))


@pytest.mark.parametrize("path", ["/", "/projects/acme"])
def test_a_frontend_path_serves_the_index(built_client: TestClient, path: str) -> None:
    response = built_client.get(path)

    assert response.status_code == 200
    assert response.text == _INDEX_HTML
    assert response.headers["content-type"].startswith("text/html")
    assert response.headers["cache-control"] == "no-cache"


def test_an_asset_is_served_as_immutable(built_client: TestClient) -> None:
    response = built_client.get("/assets/x.js")

    assert response.status_code == 200
    assert response.text == _ASSET_JS
    assert response.headers["cache-control"] == "public, max-age=31536000, immutable"


@pytest.mark.parametrize(
    ("file_name", "media_type"),
    [
        ("x.js", "text/javascript; charset=utf-8"),
        ("x.mjs", "text/javascript; charset=utf-8"),
        ("x.css", "text/css; charset=utf-8"),
    ],
)
def test_an_asset_the_browser_checks_keeps_its_type_whatever_the_machine_maps(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, file_name: str, media_type: str
) -> None:
    # Arrange
    # Python reads the Windows registry for its guesses, and a registry can map any of
    # these to text/plain.
    monkeypatch.setattr("starlette.responses.guess_type", lambda *_, **__: ("text/plain", None))
    static_dir = tmp_path / "static"
    (static_dir / "assets").mkdir(parents=True)
    (static_dir / "index.html").write_text(_INDEX_HTML, encoding="utf-8")
    (static_dir / "assets" / file_name).write_text(_ASSET_JS, encoding="utf-8")
    client = TestClient(build_app(static_dir=static_dir))

    # Act
    response = client.get(f"/assets/{file_name}")

    # Assert
    assert response.headers["content-type"] == media_type


def test_a_file_at_the_top_of_the_build_is_served_as_itself(built_client: TestClient) -> None:
    response = built_client.get("/favicon.svg")

    assert response.status_code == 200
    assert response.text == _FAVICON_SVG
    assert response.headers["cache-control"] == "no-cache"


def test_the_third_party_notices_are_served_as_text(built_client: TestClient) -> None:
    response = built_client.get("/THIRD_PARTY_NOTICES.txt")

    assert response.text == _NOTICES_TXT
    assert response.headers["content-type"].startswith("text/plain")


def test_an_api_path_reaches_the_api(built_client: TestClient) -> None:
    response = built_client.get("/api/projects")

    assert response.status_code == 200
    assert response.headers["content-type"] == "application/json"


@pytest.mark.parametrize("path", ["/api", "/api/nope"])
def test_an_unknown_api_path_is_a_problem_not_a_page(built_client: TestClient, path: str) -> None:
    response = built_client.get(path)

    assert response.status_code == 404
    assert response.headers["content-type"] == "application/problem+json"


def test_an_api_path_with_the_wrong_method_is_refused_by_the_api(
    built_client: TestClient,
) -> None:
    response = built_client.get("/api/projects/p/networks/n/runs")

    assert response.status_code == 405
    assert response.headers["content-type"] == "application/problem+json"


def test_without_a_build_the_root_names_the_bundle_target(unbuilt_client: TestClient) -> None:
    response = unbuilt_client.get("/")

    assert response.status_code == 200
    assert response.headers["content-type"].startswith("text/plain")
    assert "make bundle" in response.text


def test_the_openapi_document_is_the_api_apps_alone(built_client: TestClient) -> None:
    response = built_client.get("/api/openapi.json")

    paths = response.json()["paths"]
    assert response.json() == build_api_app().openapi()
    assert not [path for path in paths if path.startswith("/assets") or "{path}" in path]


@pytest.mark.parametrize(
    ("is_built", "serves_mcp", "mcp_own_address", "expected"),
    [
        (True, True, None, "<!doctype html><title>view</title>"),
        (True, False, ("0.0.0.0", 8081), "<!doctype html><title>view</title>"),
        (False, True, None, None),
        (True, False, None, None),
    ],
)
@pytest.mark.parametrize(
    ("file_name", "argument"), [("mcp-chart.html", "chart_view"), ("mcp-map.html", "map_view")]
)
def test_a_view_built_beside_the_frontend_reaches_an_api_that_serves_mcp(
    monkeypatch: pytest.MonkeyPatch,
    tmp_path: Path,
    file_name: str,
    argument: str,
    is_built: bool,
    serves_mcp: bool,
    mcp_own_address: tuple[str, int] | None,
    expected: str | None,
) -> None:
    # Arrange
    static_dir = tmp_path / "static"
    static_dir.mkdir()
    if is_built:
        (static_dir / file_name).write_text("<!doctype html><title>view</title>", encoding="utf-8")
    seen: list[str | None] = []

    def capture(**settings: Any) -> FastAPI:
        seen.append(settings[argument])
        return FastAPI()

    monkeypatch.setattr(app_module, "build_api_app", capture)

    # Act
    build_app(static_dir=static_dir, serves_mcp=serves_mcp, mcp_own_address=mcp_own_address)

    # Assert
    assert seen == [expected]
