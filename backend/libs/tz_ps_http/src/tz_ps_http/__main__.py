from __future__ import annotations

import uvicorn

from tz_ps_conductor import get_config
from tz_ps_http.app import build_app
from tz_ps_http.config import GRACEFUL_SHUTDOWN_SECONDS, HttpServerConfig
from tz_ps_http.cross_site import build_cross_site_policy
from tz_ps_http.mcp import find_mcp_own_address, is_mcp_served


def main() -> None:
    server = get_config(HttpServerConfig)
    serves_mcp = is_mcp_served(server.host)
    uvicorn.run(
        build_app(
            allowed_origins=server.allowed_origins,
            serves_mcp=serves_mcp,
            mcp_own_address=find_mcp_own_address(),
            cross_site=build_cross_site_policy(server),
        ),
        host=server.host,
        port=server.port,
        log_config=None,
        timeout_graceful_shutdown=GRACEFUL_SHUTDOWN_SECONDS if serves_mcp else None,
    )


if __name__ == "__main__":
    main()
