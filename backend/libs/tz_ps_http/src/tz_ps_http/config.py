from __future__ import annotations

from typing import ClassVar

from pydantic import Field, field_validator
from tz_ps_models import Config

DEFAULT_HOST = "127.0.0.1"
DEFAULT_PORT = 8080
# Applied on a server an MCP client can hold open: the API server when MCP is mounted
# on it, and the dedicated listener otherwise. Without a bound uvicorn waits for the
# client forever, so the storage lock stays held. An API server with MCP on the other
# port has no bound, so an import or save in flight is never cut off.
GRACEFUL_SHUTDOWN_SECONDS = 5
DEFAULT_MAX_IMPORT_BYTES = 1 << 30
DEFAULT_LIVE_EVALUATION_MAX_VALUES = 250_000
DEFAULT_LIVE_EVALUATION_MAX_COMPONENTS = 1_000


def as_host_name(value: str) -> str | None:
    """The lower-case name in a ``Host`` header, without brackets or port. Names are
    compared whole, so ``localhost.evil.example`` is not ``localhost``."""
    if value.startswith("["):
        name, bracket, rest = value[1:].partition("]")
        if not bracket or ":" not in name:
            return None
    else:
        name, colon, port = value.partition(":")
        rest = colon + port
    if rest and not (rest.startswith(":") and rest[1:].isascii() and rest[1:].isdigit()):
        return None
    return name.lower() or None


class HttpServerConfig(Config):
    key: ClassVar[str] = "http_server"

    host: str = DEFAULT_HOST
    port: int = Field(default=DEFAULT_PORT, ge=0)
    """0 asks the OS for a free port."""
    allowed_origins: list[str] = Field(default_factory=list)
    """Also the only origins a write is taken from when the server checks origins, so a
    deployment that sets ``allowed_hosts`` lists the origin its own pages load from."""
    allowed_hosts: list[str] = Field(default_factory=list)
    """Host names, without a port. Unused on a loopback ``host``, which answers only the
    loopback names. On any other ``host`` an empty list leaves every request unchecked,
    and a non-empty one refuses a ``Host`` outside it and a write from an origin outside
    ``allowed_origins``."""
    max_import_bytes: int = Field(default=DEFAULT_MAX_IMPORT_BYTES, ge=1)
    live_evaluation_max_values: int = Field(default=DEFAULT_LIVE_EVALUATION_MAX_VALUES, ge=0)
    """Components times timesteps, above which a network is not worked out on each pause
    in typing a draft custom statistic."""
    live_evaluation_max_components: int = Field(
        default=DEFAULT_LIVE_EVALUATION_MAX_COMPONENTS, ge=0
    )
    """Components above which a network is not worked out on each pause in typing, however
    few its timesteps: the time a draft takes follows the component count."""

    # An entry that cannot be read would otherwise be dropped, and a list left empty
    # turns both checks off on a non-loopback host.
    @field_validator("allowed_hosts")
    @classmethod
    def _validate_allowed_hosts(cls, hosts: list[str]) -> list[str]:
        unreadable = [host for host in hosts if as_host_name(host) is None]
        if unreadable:
            raise ValueError(f"allowed_hosts: not a host name: {unreadable}")
        return hosts
