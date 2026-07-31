from __future__ import annotations

import uvicorn

from tz_ps_composer import get_config
from tz_ps_http.app import app
from tz_ps_http.config import HttpServerConfig


def main() -> None:
    server = get_config(HttpServerConfig)
    uvicorn.run(app, host=server.host, port=server.port)


if __name__ == "__main__":
    main()
