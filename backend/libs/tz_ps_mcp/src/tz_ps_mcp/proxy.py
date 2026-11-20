from __future__ import annotations

import socket
import sys
from urllib.parse import urlsplit

import anyio
from mcp.client.streamable_http import streamable_http_client
from mcp.server.stdio import stdio_server
from mcp.shared.message import SessionMessage

from tz_ps_mcp.app import MCP_PATH

_PROBE_TIMEOUT_SECONDS = 2.0


class BackendUnreachableError(Exception):
    def __init__(self, url: str) -> None:
        super().__init__(
            f"no Conductor answers at {url}. Start it, or pass --url with the address it serves on"
        )


def build_mcp_url(base_url: str) -> str:
    return f"{base_url.rstrip('/')}{MCP_PATH}"


def validate_backend_reachable(url: str) -> None:
    parts = urlsplit(url)
    if parts.hostname is None:
        raise BackendUnreachableError(url)
    port = parts.port or (443 if parts.scheme == "https" else 80)
    try:
        socket.create_connection((parts.hostname, port), timeout=_PROBE_TIMEOUT_SECONDS).close()
    except OSError as exc:
        raise BackendUnreachableError(url) from exc


def run_proxy(url: str) -> None:
    """Forwards each message between this process's stdin and stdout and the server at
    ``url``, for a client that starts a local server only as a command."""
    validate_backend_reachable(url)
    anyio.run(_run_message_relay, url)


async def _run_message_relay(url: str) -> None:
    async with (
        streamable_http_client(url) as (remote_read, remote_write),
        stdio_server() as (local_read, local_write),
        anyio.create_task_group() as group,
    ):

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
