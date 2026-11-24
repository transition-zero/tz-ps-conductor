from __future__ import annotations

import logging
from typing import ClassVar

from tz_ps_models import Config

from tz_ps_conductor import get_config

logger = logging.getLogger(__name__)

_LOOPBACK_HOSTS = frozenset({"127.0.0.1", "localhost", "::1"})
IMPORT_FOLDER_NAME = "imports"


class McpConfig(Config):
    key: ClassVar[str] = "mcp"

    enabled: bool = False
    """True mounts ``/api/mcp``, and only while the server listens on a loopback host."""

    import_folder: str | None = None
    """The one folder the tools read a file from. None is the storage root's
    ``imports`` folder."""


def is_loopback_host(host: str) -> bool:
    return host.strip("[]") in _LOOPBACK_HOSTS


def is_mcp_served(host: str) -> bool:
    return get_config(McpConfig).enabled and is_loopback_host(host)


def log_unserved_mcp(host: str) -> None:
    if get_config(McpConfig).enabled and not is_loopback_host(host):
        logger.warning(
            "mcp.enabled is true, but %s is not a loopback host, so /api/mcp is not served",
            host,
        )
