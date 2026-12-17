from __future__ import annotations

import asyncio
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from dataclasses import dataclass

import anyio
from mcp.server import MCPServer
from mcp.server.transport_security import TransportSecuritySettings
from starlette.routing import BaseRoute
from starlette.types import ASGIApp, Receive, Scope, Send

from tz_ps_http.cross_site import LOOPBACK_NAMES
from tz_ps_http.mcp.server import McpSettings, build_mcp_server
from tz_ps_http.mcp.usage_sender import UsageSender
from tz_ps_http.mcp.workspace import Workspace, write_workspace_or_warn

MCP_PATH = "/api/mcp"
# A web page the browser serves from any other origin is refused with 403, and a Host
# outside these with 421, so a page cannot reach the server through DNS rebinding.
# Fixed, never widened by http_server.allowed_hosts or allowed_origins.
_HOSTS = [f"[{name}]" if ":" in name else name for name in LOOPBACK_NAMES]
_TRANSPORT_SECURITY = TransportSecuritySettings(
    enable_dns_rebinding_protection=True,
    allowed_hosts=[form for host in _HOSTS for form in (host, f"{host}:*")],
    allowed_origins=[form for host in _HOSTS for form in (f"http://{host}", f"http://{host}:*")],
)


@dataclass(frozen=True)
class McpApp:
    """``routes`` go on the host app's own router at ``MCP_PATH``, not under a mount: a
    mount on ``/api`` would match every API path in full and hide the API's own 405 and
    trailing-slash redirect."""

    server: MCPServer
    routes: list[BaseRoute]
    usage_sender: UsageSender | None = None
    workspace: Workspace | None = None

    @asynccontextmanager
    async def run(self) -> AsyncIterator[None]:
        """The host app's lifespan enters this; a route on its router has no lifespan of its
        own. The usage worker's stop is blocking, so it goes to a worker thread."""
        if self.usage_sender is not None:
            self.usage_sender.start()
        try:
            async with self.server.session_manager.run(), anyio.create_task_group() as tasks:
                if self.workspace is not None:
                    tasks.start_soon(
                        anyio.to_thread.run_sync,
                        write_workspace_or_warn,
                        self.server,
                        self.workspace,
                    )
                yield
        finally:
            if self.usage_sender is not None:
                await _stop_the_usage_sender(self.usage_sender)


async def _stop_the_usage_sender(sender: UsageSender) -> None:
    """A stop is blocking only while a worker runs, so a sender whose worker never started
    needs no thread of its own: a machine with no thread left would raise for one."""
    if sender.is_worker_running:
        await asyncio.to_thread(sender.stop)
    else:
        sender.stop()


def build_mcp_app(settings: McpSettings) -> McpApp:
    server = build_mcp_server(settings)
    # Streamed, not JSON: the SDK drops a JSON response's progress notifications, which
    # get_import sends while it waits.
    starlette_app = server.streamable_http_app(
        streamable_http_path=MCP_PATH,
        json_response=False,
        stateless_http=True,
        transport_security=_TRANSPORT_SECURITY,
    )
    return McpApp(
        server=server,
        routes=list(starlette_app.routes),
        usage_sender=settings.usage_sender,
        workspace=settings.workspace,
    )


class McpEncodingMiddleware:
    """Drops ``Accept-Encoding`` on the MCP path, so the host's GZip middleware never
    buffers a response the client reads as it streams."""

    def __init__(self, app: ASGIApp) -> None:
        self._app = app

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] == "http" and scope.get("path", "") == MCP_PATH:
            scope = {
                **scope,
                "headers": [
                    header for header in scope["headers"] if header[0] != b"accept-encoding"
                ],
            }
        await self._app(scope, receive, send)
