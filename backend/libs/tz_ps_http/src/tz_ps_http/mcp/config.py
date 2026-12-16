from __future__ import annotations

import logging
import os
import re
from collections.abc import Sequence
from pathlib import Path
from typing import Any, ClassVar

from pydantic import Field, StrictBool, model_validator
from tz_ps_models import Config

from tz_ps_conductor import InvalidConfigError, get_config
from tz_ps_http.cross_site import is_loopback_host

logger = logging.getLogger(__name__)

IMPORT_FOLDER_NAME = "mcp-imports"
MCP_OWN_PORT = 8081
EXPORT_FOLDER_NAME = "mcp-exports"
DEFAULT_MAX_RESPONSE_BYTES = 60_000
DEFAULT_USAGE_LOOKUP = "https://find.userpilot.io"
DEFAULT_USAGE_USER_ID = "tz-ps-conductor-server"
USAGE_EVENTS_ENV_VAR = "TZ_PS_CONDUCTOR_USAGE_EVENTS"
USAGE_APP_TOKEN_ENV_VAR = "TZ_PS_CONDUCTOR_USAGE_APP_TOKEN"
_USAGE_EVENTS_BY_WORD = {
    "1": True,
    "true": True,
    "yes": True,
    "on": True,
    "0": False,
    "false": False,
    "no": False,
    "off": False,
}
_TOKEN_VALUE = re.compile(r"[A-Za-z0-9_.-]+")
_LOGGED_WARNINGS: set[str] = set()


def _log_once(warning: str) -> None:
    """Every read of a config section validates it again, so one mistake would otherwise log
    once for each read."""
    if warning in _LOGGED_WARNINGS:
        return
    _LOGGED_WARNINGS.add(warning)
    logger.warning("%s", warning)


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

    usage_events: StrictBool = False
    """True sends the MCP usage events to Userpilot. ``USAGE_EVENTS_ENV_VAR``, when it
    holds a word this server reads, replaces it, so a launcher can switch it without
    editing the document. With no token in ``USAGE_APP_TOKEN_ENV_VAR`` nothing is sent,
    whatever this says."""

    usage_endpoint: str = DEFAULT_USAGE_LOOKUP
    """The host that answers which ingest address an app token belongs to. The answer names
    the account's own region, so no setting here chooses between Userpilot's regions."""

    usage_user_id: str = DEFAULT_USAGE_USER_ID
    """The one ``user_id`` every usage event carries. It stands for the server, not for a
    person, and carries no name, no email address and no machine name. The channel identifies
    this user before each event, so nobody has to create it in Userpilot first."""

    max_response_bytes: int = Field(default=DEFAULT_MAX_RESPONSE_BYTES, gt=0)
    """The most the text of one capped tool response holds. A response must fit the
    tool-output limit of the MCP client in use: the default fits the smallest limit of
    the clients tested so far, which is 25,000 tokens, Claude Code's default, at about 2.5
    characters of numeric JSON for each token. Lower it for a client with a smaller
    limit."""

    @model_validator(mode="before")
    @classmethod
    def _build_values_with_the_environment(cls, data: Any) -> Any:
        """A usage value this cannot read is dropped, so the default stands. A refused
        ``mcp`` section turns every MCP tool off, which no mistake in a telemetry setting
        may do, in the environment or in the document."""
        if not isinstance(data, dict):
            return data
        values = _build_values_without_unreadable_usage_settings(data)
        switched = find_switched_usage_events()
        return values if switched is None else {**values, "usage_events": switched}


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


_USAGE_SETTING_TYPES: tuple[tuple[str, type | tuple[type, ...]], ...] = (
    ("usage_events", bool),
    ("usage_endpoint", str),
    ("usage_user_id", str),
)


def _build_values_without_unreadable_usage_settings(data: dict[str, Any]) -> dict[str, Any]:
    values = dict(data)
    for key, wanted in _USAGE_SETTING_TYPES:
        if key in values and not isinstance(values[key], wanted):
            _log_once(f"mcp.{key} holds a value this server cannot read, so its default stands")
            del values[key]
    return values


def find_switched_usage_events() -> bool | None:
    """None when the variable is absent, empty or holds a word this cannot read."""
    raw = os.environ.get(USAGE_EVENTS_ENV_VAR, "").strip().lower()
    if not raw:
        return None
    switched = _USAGE_EVENTS_BY_WORD.get(raw)
    if switched is None:
        _log_once(
            f"{USAGE_EVENTS_ENV_VAR} holds a word this server cannot read, "
            "so mcp.usage_events is unchanged"
        )
    return switched


def find_usage_app_token() -> str | None:
    """None for a token an address cannot carry."""
    raw = os.environ.get(USAGE_APP_TOKEN_ENV_VAR, "")
    if not raw.strip():
        return None
    # Spaces only: a newline must stay, so that a token holding one is refused.
    if not _TOKEN_VALUE.fullmatch(raw.strip(" ")):
        # Never the value: a refused address puts it in the text of the failure it raises.
        _log_once(f"{USAGE_APP_TOKEN_ENV_VAR} holds a character an address cannot carry")
        return None
    return raw.strip(" ")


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
