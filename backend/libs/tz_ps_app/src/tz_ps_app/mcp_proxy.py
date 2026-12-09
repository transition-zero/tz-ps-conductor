from __future__ import annotations

import sys
from urllib.error import HTTPError, URLError
from urllib.parse import urlsplit
from urllib.request import ProxyHandler, Request, build_opener

import anyio
import httpx2
from mcp.client.streamable_http import streamable_http_client
from mcp.server.stdio import stdio_server
from mcp.shared.message import SessionMessage
from tz_ps_http.mcp import MCP_OWN_PORT, MCP_PATH

_PROBE_TIMEOUT_SECONDS = 2.0
# The SDK's own defaults: a server may hold a response stream open for minutes.
_RELAY_TIMEOUT = httpx2.Timeout(30.0, read=300.0)
_MISDIRECTED_REQUEST = 421


class BackendUnreachableError(Exception):
    def __init__(self, url: str) -> None:
        super().__init__(
            f"no Conductor answers at {url}. Start it, or pass --url with the address it serves on"
        )


class McpNotServedError(Exception):
    def __init__(self, url: str) -> None:
        super().__init__(
            f"Conductor at {url} does not serve MCP: set mcp.enabled to true and serve on a "
            f"loopback host, or set mcp.own_port to serve it on port {MCP_OWN_PORT}"
        )


class HostNotAllowedError(Exception):
    def __init__(self, url: str) -> None:
        super().__init__(
            f"Conductor at {url} refuses the host in --url: use 127.0.0.1, localhost or [::1]"
        )


def build_mcp_url(base_url: str) -> str:
    base = base_url.rstrip("/")
    return base if urlsplit(base).path == MCP_PATH else f"{base}{MCP_PATH}"


def validate_backend_reachable(url: str) -> None:
    """A port that accepts TCP is not enough: the URL has to serve the MCP path. The MCP
    endpoint answers a GET that does not accept an event stream with an error status,
    so a 404 or any 2xx means something else answers there. The probe and the relay both
    ignore the proxy variables, which would otherwise send a loopback address to a proxy
    whose own error status passes the probe."""
    parts = urlsplit(url)
    if parts.hostname is None:
        raise BackendUnreachableError(url)
    request = Request(url, method="GET", headers={"Accept": "application/json"})
    try:
        with build_opener(ProxyHandler({})).open(
            request, timeout=_PROBE_TIMEOUT_SECONDS
        ) as response:
            status = response.status
    except HTTPError as exc:
        status = exc.code
    except (TimeoutError, URLError, OSError) as exc:
        raise BackendUnreachableError(url) from exc
    if status == _MISDIRECTED_REQUEST:
        raise HostNotAllowedError(url)
    if status == 404 or 200 <= status < 300:
        raise McpNotServedError(url)


def run_proxy(url: str) -> None:
    """Forwards each message between this process's stdin and stdout and the server at
    ``url``, for a client that starts a local server only as a command."""
    validate_backend_reachable(url)
    anyio.run(_run_message_relay, url)


async def _run_message_relay(url: str) -> None:
    async with (
        httpx2.AsyncClient(timeout=_RELAY_TIMEOUT, trust_env=False) as client,
        streamable_http_client(url, http_client=client) as (remote_read, remote_write),
        stdio_server() as (local_read, local_write),
    ):
        try:
            async with anyio.create_task_group() as group:

                async def write_local_messages_to_remote() -> None:
                    async for message in local_read:
                        if isinstance(message, SessionMessage):
                            await remote_write.send(message)
                    group.cancel_scope.cancel()

                group.start_soon(write_local_messages_to_remote)
                async for message in remote_read:
                    if isinstance(message, Exception):
                        sys.stderr.write(f"tz-ps-conductor mcp: {message}\n")
                        sys.stderr.flush()
                        continue
                    await local_write.send(message)
                group.cancel_scope.cancel()
        finally:
            # Closed after the relay and before stdio_server exits, so its stdout
            # writer can finish instead of being cancelled while a message is out.
            await local_write.aclose()
