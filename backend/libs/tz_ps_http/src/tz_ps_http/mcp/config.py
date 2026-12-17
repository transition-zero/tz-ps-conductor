from __future__ import annotations

import logging
from collections.abc import Sequence
from pathlib import Path
from typing import ClassVar

from pydantic import Field, StrictBool
from tz_ps_models import Config

from tz_ps_conductor import InvalidConfigError, get_config
from tz_ps_http.cross_site import is_loopback_host

logger = logging.getLogger(__name__)

IMPORT_FOLDER_NAME = "mcp-imports"
MCP_OWN_PORT = 8081
EXPORT_FOLDER_NAME = "mcp-exports"
WORKSPACE_FOLDER_NAME = "mcp-workspace"
DEFAULT_MAX_RESPONSE_BYTES = 60_000


class McpConfig(Config):
    key: ClassVar[str] = "mcp"

    enabled: StrictBool = False
    """True serves MCP: on the API when its host is loopback, or on ``MCP_OWN_PORT`` when
    ``own_port`` is true. Strict, so a string such as ``"on"`` cannot turn on a server
    with no sign-in."""

    allow_deletes: StrictBool = False
    """True adds the tools that delete what no version brings back, which is
    delete_network. Read at start, as ``enabled`` is."""

    own_port: bool = False
    """True listens on ``own_host:MCP_OWN_PORT`` instead of mounting on the API."""

    own_host: str = "127.0.0.1"
    """MCP has no sign-in, so only a container sets ``0.0.0.0``, and publishes the port on
    the host's loopback alone."""

    import_folder: str | None = None
    """The one folder the tools read a file from. None is the storage root's
    ``mcp-imports`` folder."""

    export_folder: str | None = None
    """The one folder the tools write an export to. None is the storage root's
    ``mcp-exports`` folder."""

    max_response_bytes: int = Field(default=DEFAULT_MAX_RESPONSE_BYTES, gt=0)
    """The most the text of one capped tool response holds. A response must fit the
    tool-output limit of the MCP client in use: the default fits the smallest limit of
    the clients tested so far, which is 25,000 tokens, Claude Code's default, at about 2.5
    characters of numeric JSON for each token. Lower it for a client with a smaller
    limit."""


class ImportFolderOverlapsStagingError(InvalidConfigError):
    def __init__(self, folder: Path, staging: Path) -> None:
        super().__init__(
            f"mcp.import_folder {folder} overlaps {staging}, where the server stages "
            "uploads; name a folder outside it"
        )


class ExportFolderOverlapsError(InvalidConfigError):
    def __init__(self, folder: Path, other: Path) -> None:
        super().__init__(
            f"mcp.export_folder {folder} overlaps {other}, which the server stages uploads "
            "in or reads imports from; name a folder outside it"
        )


def validate_import_folder(folder: Path, staging: Path) -> None:
    """The server writes and deletes its staged files in ``staging``, so a tool must not
    read there, and a user tidying the import folder must not delete them."""
    if _is_overlap(folder, staging):
        raise ImportFolderOverlapsStagingError(
            _normalise_folder(folder), _normalise_folder(staging)
        )


def validate_export_folder(folder: Path, others: Sequence[Path]) -> None:
    """A tool writes files into ``folder``, so it is none of ``others``, the folders the
    server stages uploads in and reads imports from, nor holds or sits inside one."""
    for other in others:
        if _is_overlap(folder, other):
            raise ExportFolderOverlapsError(_normalise_folder(folder), _normalise_folder(other))


def _is_overlap(folder: Path, other: Path) -> bool:
    resolved, resolved_other = _normalise_folder(folder), _normalise_folder(other)
    return resolved.is_relative_to(resolved_other) or resolved_other.is_relative_to(resolved)


def _normalise_folder(folder: Path) -> Path:
    return folder.expanduser().resolve()


def find_mcp_config() -> McpConfig | None:
    """None when the ``mcp`` section is invalid: MCP is then off, and the server still
    starts."""
    try:
        return get_config(McpConfig)
    except InvalidConfigError:
        return None


def find_mcp_config_error() -> InvalidConfigError | None:
    try:
        get_config(McpConfig)
    except InvalidConfigError as exc:
        return exc
    return None


def is_mcp_served(host: str) -> bool:
    """True when ``/api/mcp`` is mounted on the API's own server."""
    config = find_mcp_config()
    return config is not None and config.enabled and not config.own_port and is_loopback_host(host)


def is_mcp_delete_allowed() -> bool:
    config = find_mcp_config()
    return config is not None and config.allow_deletes


def is_mcp_on_its_own_port() -> bool:
    config = find_mcp_config()
    return config is not None and config.enabled and config.own_port


def find_mcp_own_port() -> int | None:
    """The port MCP is configured to listen on apart from the API, even while it is off."""
    config = find_mcp_config()
    return MCP_OWN_PORT if config is not None and config.own_port else None


def log_unserved_mcp(host: str) -> None:
    config = find_mcp_config()
    if config is not None and config.enabled and not config.own_port and not is_loopback_host(host):
        logger.warning(
            "mcp.enabled is true, but %s is not a loopback host, so /api/mcp is not served",
            host,
        )
