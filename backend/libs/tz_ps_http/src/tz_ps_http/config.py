from __future__ import annotations

from typing import ClassVar

from tz_ps_models import Config

DEFAULT_HOST = "127.0.0.1"
DEFAULT_PORT = 8080


class HttpServerConfig(Config):
    key: ClassVar[str] = "http_server"

    host: str = DEFAULT_HOST
    port: int = DEFAULT_PORT
