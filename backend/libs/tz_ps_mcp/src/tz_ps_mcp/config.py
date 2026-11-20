from __future__ import annotations

from typing import ClassVar

from tz_ps_models import Config


class McpConfig(Config):
    key: ClassVar[str] = "mcp"

    enabled: bool = False
    """True mounts ``/api/mcp``, and only while the server listens on a loopback host."""
