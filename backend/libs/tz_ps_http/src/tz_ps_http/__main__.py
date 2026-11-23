from __future__ import annotations

import uvicorn

from tz_ps_conductor import get_config
from tz_ps_http.app import build_app
from tz_ps_http.config import HttpServerConfig


def main() -> None:
    server = get_config(HttpServerConfig)
    uvicorn.run(
        build_app(allowed_origins=server.allowed_origins),
        host=server.host,
        port=server.port,
        log_config=None,
    )


if __name__ == "__main__":
    main()
