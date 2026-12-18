from __future__ import annotations

import asyncio
import logging
import threading
from collections.abc import AsyncIterator, Iterator
from contextlib import asynccontextmanager, contextmanager
from dataclasses import dataclass
from pathlib import Path
from typing import override

import uvicorn
from starlette.applications import Starlette
from tz_ps_datawarehouse import StorageConfig

from tz_ps_conductor import get_config
from tz_ps_conductor.import_staging import IMPORT_STAGING_DIRECTORY
from tz_ps_http.config import GRACEFUL_SHUTDOWN_SECONDS, HttpServerConfig
from tz_ps_http.mcp.app import MCP_PATH, build_mcp_app
from tz_ps_http.mcp.config import (
    EXPORT_FOLDER_NAME,
    IMPORT_FOLDER_NAME,
    MCP_OWN_PORT,
    WORKSPACE_FOLDER_NAME,
    McpConfig,
    find_mcp_config,
    find_usage_app_token,
    validate_export_folder,
    validate_import_folder,
)
from tz_ps_http.mcp.export_tools import discard_unfinished_export_files
from tz_ps_http.mcp.served_url import SERVED_URL_FILENAME
from tz_ps_http.mcp.server import McpSettings
from tz_ps_http.mcp.usage_channel import SERVER_PAGE, ChannelSettings, UsageChannel
from tz_ps_http.mcp.usage_identity import read_usage_user_id
from tz_ps_http.mcp.usage_sender import UsageSender, is_secure_endpoint
from tz_ps_http.mcp.workspace import Workspace

logger = logging.getLogger(__name__)

# A bind finishes at once. The polls only catch a listener that never reports it started.
_LISTENER_START_POLLS = 1000
_LISTENER_START_PAUSE_SECONDS = 0.01
# uvicorn's own graceful shutdown may take GRACEFUL_SHUTDOWN_SECONDS before it returns.
_LISTENER_STOP_SECONDS = 2 * GRACEFUL_SHUTDOWN_SECONDS


class McpListenerError(RuntimeError): ...


@dataclass
class McpListener:
    server: uvicorn.Server
    task: asyncio.Task[None]
    address: str


class _ListenerServer(uvicorn.Server):
    """Leaves the signals to the API server, whose handlers ``serve`` would replace."""

    @override
    @contextmanager
    def capture_signals(self) -> Iterator[None]:
        yield


def build_mcp_settings(chart_view: str | None = None, map_view: str | None = None) -> McpSettings:
    config = get_config(McpConfig)
    storage = get_config(StorageConfig)
    root = storage.resolved_root_path
    staging = root / IMPORT_STAGING_DIRECTORY
    import_folder = _build_mcp_folder(config.import_folder, root / IMPORT_FOLDER_NAME)
    validate_import_folder(import_folder, staging)
    export_folder = _build_mcp_folder(config.export_folder, root / EXPORT_FOLDER_NAME)
    validate_export_folder(export_folder, (staging, import_folder))
    for configured, folder in (
        (config.import_folder, import_folder),
        (config.export_folder, export_folder),
    ):
        # Only the default: a mistyped path must not become an empty folder that looks right.
        if configured is None:
            folder.mkdir(parents=True, exist_ok=True)
    discard_unfinished_export_files(export_folder)
    return McpSettings(
        import_folder=import_folder,
        export_folder=export_folder,
        max_response_bytes=config.max_response_bytes,
        chart_view=chart_view,
        allows_deletes=config.allow_deletes,
        map_view=map_view,
        usage_sender=build_usage_sender(config, storage.state_path),
        workspace=Workspace(
            folder=root / WORKSPACE_FOLDER_NAME,
            served_url_record=storage.state_path / SERVED_URL_FILENAME,
            url=f"http://127.0.0.1:{MCP_OWN_PORT}{MCP_PATH}" if config.own_port else None,
            configured_url=_build_configured_url(get_config(HttpServerConfig)),
        ),
    )


def _build_configured_url(http_server: HttpServerConfig) -> str | None:
    if http_server.port == 0:
        return None
    host = f"[{http_server.host}]" if ":" in http_server.host else http_server.host
    return f"http://{host}:{http_server.port}{MCP_PATH}"


def build_usage_sender(config: McpConfig, state_path: Path) -> UsageSender | None:
    """None when the switch is off, when the environment holds no app token, and when the
    endpoint is not an HTTPS one: an event Userpilot cannot accept is one the server must
    not collect, and a plain HTTP request would put the app token on the wire."""
    if not config.usage_events:
        return None
    if not is_secure_endpoint(config.usage_endpoint):
        logger.warning("mcp.usage_endpoint is not an https address, so usage events are off")
        return None
    app_token = find_usage_app_token()
    if app_token is None:
        return None
    stop = threading.Event()
    channel = UsageChannel(
        ChannelSettings(
            lookup_url=config.usage_endpoint,
            app_token=app_token,
            user_id=read_usage_user_id(state_path),
            page=SERVER_PAGE,
        ),
        stop.is_set,
    )
    return UsageSender(channel.write_event, stop=stop)


def _build_mcp_folder(configured: str | None, default: Path) -> Path:
    return default if configured is None else Path(configured).expanduser()


def build_standalone_mcp_app(settings: McpSettings) -> Starlette:
    mcp = build_mcp_app(settings)

    @asynccontextmanager
    async def run_lifespan(_app: Starlette) -> AsyncIterator[None]:
        async with mcp.run():
            yield

    return Starlette(routes=mcp.routes, lifespan=run_lifespan)


def find_mcp_own_address() -> tuple[str, int] | None:
    config = find_mcp_config()
    if config is None or not (config.enabled and config.own_port):
        return None
    return config.own_host, MCP_OWN_PORT


def build_mcp_listener(
    host: str, port: int, *, chart_view: str | None = None, map_view: str | None = None
) -> uvicorn.Server:
    return _ListenerServer(
        uvicorn.Config(
            build_standalone_mcp_app(build_mcp_settings(chart_view, map_view)),
            host=host,
            port=port,
            log_config=None,
            timeout_graceful_shutdown=GRACEFUL_SHUTDOWN_SECONDS,
        )
    )


async def start_mcp_listener(
    host: str, port: int, *, chart_view: str | None = None, map_view: str | None = None
) -> McpListener:
    server = build_mcp_listener(host, port, chart_view=chart_view, map_view=map_view)
    address = f"{host}:{port}"
    task = asyncio.create_task(_run_listener(server, address))
    try:
        for _ in range(_LISTENER_START_POLLS):
            if server.started:
                return McpListener(server, task, address)
            if task.done():
                _raise_if_the_listener_stopped(task, address)
            await asyncio.sleep(_LISTENER_START_PAUSE_SECONDS)
        server.should_exit = True
        await _stop_within_deadline(task)
    except BaseException:
        if not task.done():
            await _stop_task(server, task)
        raise
    raise McpListenerError(f"MCP did not listen on {address}")


async def stop_mcp_listener(listener: McpListener) -> None:
    await _stop_task(listener.server, listener.task)


async def _run_listener(server: uvicorn.Server, address: str) -> None:
    """uvicorn exits on a port it cannot bind, and a task re-raises ``SystemExit`` out of
    the event loop, past the API's start-up error reporting."""
    try:
        await server.serve()
    except SystemExit as exc:
        raise McpListenerError(f"MCP could not listen on {address}") from exc


def _raise_if_the_listener_stopped(task: asyncio.Task[None], address: str) -> None:
    task.result()
    raise McpListenerError(f"MCP stopped before it listened on {address}")


async def _stop_task(server: uvicorn.Server, task: asyncio.Task[None]) -> None:
    server.should_exit = True
    if not task.done():
        await _stop_within_deadline(task)
        return
    # A listener that died after it started: its error is otherwise never read.
    try:
        task.result()
    except BaseException:
        logger.exception("the MCP listener stopped on its own")


async def _stop_within_deadline(task: asyncio.Task[None]) -> None:
    """A lifespan stuck in ``mcp.run()`` never sees ``should_exit``."""
    try:
        await asyncio.wait_for(task, _LISTENER_STOP_SECONDS)
    except TimeoutError:
        logger.warning(
            "the MCP listener did not stop in %s s, so it was cancelled", _LISTENER_STOP_SECONDS
        )
