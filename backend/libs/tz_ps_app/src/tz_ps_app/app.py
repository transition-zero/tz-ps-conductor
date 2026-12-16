from __future__ import annotations

from collections.abc import Awaitable, Callable, Sequence
from importlib.resources import files
from pathlib import Path, PurePosixPath
from typing import override

from fastapi import FastAPI
from starlette.requests import Request
from starlette.responses import FileResponse, PlainTextResponse, Response
from starlette.routing import Match, Route
from starlette.staticfiles import StaticFiles
from starlette.types import Scope
from tz_ps_http import build_app as build_api_app
from tz_ps_http.cross_site import CrossSitePolicy
from tz_ps_http.routes import API_PREFIX

_BUILD_HINT = "No frontend is built here: run `make bundle`, then restart.\n"
_NO_CACHE = {"Cache-Control": "no-cache"}
# The name frontend/vite.mcp-view.config.ts gives the view it builds beside the frontend.
_CHART_VIEW_FILE_NAME = "mcp-chart.html"
# As frontend/vite.mcp-map-view.config.ts names its own.
_MAP_VIEW_FILE_NAME = "mcp-map.html"

_Endpoint = Callable[[Request], Awaitable[Response]]

# On Windows, Python guesses a type from the registry, which can map these to text/plain;
# a browser then refuses a module script or a stylesheet.
_MEDIA_TYPE_BY_SUFFIX = {
    ".js": "text/javascript; charset=utf-8",
    ".mjs": "text/javascript; charset=utf-8",
    ".css": "text/css; charset=utf-8",
}


class _ImmutableStaticFiles(StaticFiles):
    async def get_response(self, path: str, scope: Scope) -> Response:
        response = await super().get_response(path, scope)
        response.headers["Cache-Control"] = "public, max-age=31536000, immutable"
        media_type = _MEDIA_TYPE_BY_SUFFIX.get(PurePosixPath(path).suffix)
        if media_type is not None and response.status_code == 200:
            response.headers["Content-Type"] = media_type
        return response


class _FrontendRoute(Route):
    """Matches nothing under the API prefix, not even partially: a match here, whatever
    the method, would beat the API's own 405 and trailing-slash redirect."""

    @override
    def matches(self, scope: Scope) -> tuple[Match, Scope]:
        match, child_scope = super().matches(scope)
        if match is not Match.NONE and _is_api_path(f"/{child_scope['path_params']['path']}"):
            return Match.NONE, {}
        return match, child_scope


def build_app(
    *,
    static_dir: Path | None = None,
    allowed_origins: Sequence[str] = (),
    serves_mcp: bool = False,
    mcp_own_address: tuple[str, int] | None = None,
    cross_site: CrossSitePolicy | None = None,
) -> FastAPI:
    static = static_dir or _build_packaged_static_dir()
    has_mcp = serves_mcp or mcp_own_address is not None
    app = build_api_app(
        allowed_origins=allowed_origins,
        serves_mcp=serves_mcp,
        mcp_own_address=mcp_own_address,
        chart_view=_find_view(static, _CHART_VIEW_FILE_NAME) if has_mcp else None,
        map_view=_find_view(static, _MAP_VIEW_FILE_NAME) if has_mcp else None,
        cross_site=cross_site,
    )
    if (static / "index.html").is_file():
        app.mount("/assets", _ImmutableStaticFiles(directory=static / "assets", check_dir=False))
        app.router.routes.append(
            _FrontendRoute("/{path:path}", _build_frontend_endpoint(static), methods=["GET"])
        )
    else:
        app.add_route("/", _build_hint_response, methods=["GET"])
    return app


def _find_view(static: Path, file_name: str) -> str | None:
    view = static / file_name
    return view.read_text(encoding="utf-8") if view.is_file() else None


def _build_packaged_static_dir() -> Path:
    """The frontend is served from disk, so this package must be installed unzipped."""
    return Path(str(files("tz_ps_app") / "static"))


async def _build_hint_response(request: Request) -> Response:
    return PlainTextResponse(_BUILD_HINT)


def _build_frontend_endpoint(static: Path) -> _Endpoint:
    async def build_frontend_response(request: Request) -> Response:
        path = f"/{request.path_params['path']}"
        return FileResponse(_build_frontend_file_path(static, path), headers=_NO_CACHE)

    return build_frontend_response


def _build_frontend_file_path(static: Path, path: str) -> Path:
    """A file at the top of the build (the favicon and icons Vite copies from `public/`, and
    THIRD_PARTY_NOTICES.txt) is served as itself; every other path is a route in the app
    and gets the index."""
    candidate = static / path.removeprefix("/")
    if candidate.parent == static and candidate.is_file():
        return candidate
    return static / "index.html"


def _is_api_path(path: str) -> bool:
    return path == API_PREFIX or path.startswith(f"{API_PREFIX}/")
