from __future__ import annotations

from typing import ClassVar

from tz_ps_models import Config

from tz_ps_conductor import get_config

_LOOPBACK_HOSTS = frozenset({"127.0.0.1", "localhost", "::1"})


class McpConfig(Config):
    key: ClassVar[str] = "mcp"

    enabled: bool = False
    """True mounts ``/api/mcp``, and only while the server listens on a loopback host."""


def is_loopback_host(host: str) -> bool:
    return host.strip("[]") in _LOOPBACK_HOSTS


def is_mcp_served(host: str) -> bool:
    return get_config(McpConfig).enabled and is_loopback_host(host)
