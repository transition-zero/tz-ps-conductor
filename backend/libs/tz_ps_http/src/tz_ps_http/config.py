from __future__ import annotations

from typing import ClassVar

from pydantic import Field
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


class HttpServerConfig(Config):
    key: ClassVar[str] = "http_server"

    host: str = DEFAULT_HOST
    port: int = Field(default=DEFAULT_PORT, ge=0)
    """0 asks the OS for a free port."""
    allowed_origins: list[str] = Field(default_factory=list)
    max_import_bytes: int = Field(default=DEFAULT_MAX_IMPORT_BYTES, ge=1)
    live_evaluation_max_values: int = Field(default=DEFAULT_LIVE_EVALUATION_MAX_VALUES, ge=0)
    """Components times timesteps, above which a network is not worked out on each pause
    in typing a draft custom statistic."""
    live_evaluation_max_components: int = Field(
        default=DEFAULT_LIVE_EVALUATION_MAX_COMPONENTS, ge=0
    )
    """Components above which a network is not worked out on each pause in typing, however
    few its timesteps: the time a draft takes follows the component count."""
