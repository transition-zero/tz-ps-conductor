from __future__ import annotations

from collections.abc import AsyncIterator, Awaitable, Callable, Sequence
from contextlib import asynccontextmanager
from importlib.resources import files
from pathlib import Path
from typing import Any, override

from fastapi import FastAPI
from starlette.requests import Request
from starlette.responses import FileResponse, PlainTextResponse, Response
from starlette.routing import Match, Route
from starlette.staticfiles import StaticFiles
from starlette.types import Scope
from tz_ps_http import build_app as build_api_app
from tz_ps_http.routes import API_PREFIX
from tz_ps_mcp import McpEncodingMiddleware, build_mcp_app

_BUILD_HINT = "No frontend is built here: run `make bundle`, then restart.\n"
_NO_CACHE = {"Cache-Control": "no-cache"}

_Endpoint = Callable[[Request], Awaitable[Response]]


class _ImmutableStaticFiles(StaticFiles):
    async def get_response(self, path: str, scope: Scope) -> Response:
        response = await super().get_response(path, scope)
        response.headers["Cache-Control"] = "public, max-age=31536000, immutable"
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
    *, static_dir: Path | None = None, allowed_origins: Sequence[str] = (), serves_mcp: bool = False
) -> FastAPI:
    app = build_api_app(allowed_origins=allowed_origins)
    app.state.serves_mcp = serves_mcp
    if serves_mcp:
        _add_mcp(app)
    static = static_dir or _build_packaged_static_dir()
    if (static / "index.html").is_file():
        app.mount("/assets", _ImmutableStaticFiles(directory=static / "assets", check_dir=False))
        app.router.routes.append(
            _FrontendRoute("/{path:path}", _build_frontend_endpoint(static), methods=["GET"])
        )
    else:
        app.add_route("/", _build_hint_response, methods=["GET"])
    return app


def _add_mcp(app: FastAPI) -> None:
    mcp = build_mcp_app()
    app.router.routes.extend(mcp.routes)
    app.add_middleware(McpEncodingMiddleware)
    inner = app.router.lifespan_context

    @asynccontextmanager
    async def run_lifespan(app: FastAPI) -> AsyncIterator[Any]:
        async with inner(app) as state, mcp.run():
            yield state

    app.router.lifespan_context = run_lifespan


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
    """A file at the top of the build (the favicon and icons Vite copies from `public/`)
    is served as itself; every other path is a route in the app and gets the index."""
    candidate = static / path.removeprefix("/")
    if candidate.parent == static and candidate.is_file():
        return candidate
    return static / "index.html"


def _is_api_path(path: str) -> bool:
    return path == API_PREFIX or path.startswith(f"{API_PREFIX}/")
