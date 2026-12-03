from __future__ import annotations

import logging
from pathlib import Path
from typing import ClassVar

from tz_ps_models import Config

from tz_ps_conductor import InvalidConfigError, get_config
from tz_ps_http.cross_site import is_loopback_host

logger = logging.getLogger(__name__)

IMPORT_FOLDER_NAME = "mcp-imports"
MCP_OWN_PORT = 8081


class McpConfig(Config):
    key: ClassVar[str] = "mcp"

    enabled: bool = False
    """True serves MCP: on the API when its host is loopback, or on ``MCP_OWN_PORT`` when
    ``own_port`` is true."""

    own_port: bool = False
    """True listens on ``own_host:MCP_OWN_PORT`` instead of mounting on the API."""

    own_host: str = "127.0.0.1"
    """MCP has no sign-in, so only a container sets ``0.0.0.0``, and publishes the port on
    the host's loopback alone."""

    import_folder: str | None = None
    """The one folder the tools read a file from. None is the storage root's
    ``mcp-imports`` folder."""


class ImportFolderOverlapsStagingError(InvalidConfigError):
    def __init__(self, folder: Path, staging: Path) -> None:
        super().__init__(
            f"mcp.import_folder {folder} overlaps {staging}, where the server stages "
            "uploads; name a folder outside it"
        )


def validate_import_folder(folder: Path, staging: Path) -> None:
    """The server writes and deletes its staged files in ``staging``, so a tool must not
    read there, and a user tidying the import folder must not delete them."""
    resolved = folder.expanduser().resolve()
    resolved_staging = staging.expanduser().resolve()
    if resolved.is_relative_to(resolved_staging) or resolved_staging.is_relative_to(resolved):
        raise ImportFolderOverlapsStagingError(resolved, resolved_staging)


def is_mcp_served(host: str) -> bool:
    """True when ``/api/mcp`` is mounted on the API's own server."""
    config = get_config(McpConfig)
    return config.enabled and not config.own_port and is_loopback_host(host)


def is_mcp_on_its_own_port() -> bool:
    config = get_config(McpConfig)
    return config.enabled and config.own_port


def find_mcp_own_port() -> int | None:
    """The port MCP is configured to listen on apart from the API, even while it is off."""
    return MCP_OWN_PORT if get_config(McpConfig).own_port else None


def log_unserved_mcp(host: str) -> None:
    config = get_config(McpConfig)
    if config.enabled and not config.own_port and not is_loopback_host(host):
        logger.warning(
            "mcp.enabled is true, but %s is not a loopback host, so /api/mcp is not served",
            host,
        )
