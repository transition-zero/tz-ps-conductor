from __future__ import annotations

import logging
from pathlib import Path
from typing import ClassVar

from tz_ps_models import Config

from tz_ps_conductor import InvalidConfigError, get_config

logger = logging.getLogger(__name__)

_LOOPBACK_HOSTS = frozenset({"127.0.0.1", "localhost", "::1"})
IMPORT_FOLDER_NAME = "mcp-imports"


class McpConfig(Config):
    key: ClassVar[str] = "mcp"

    enabled: bool = False
    """True mounts ``/api/mcp``, and only while the server listens on a loopback host."""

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
