from __future__ import annotations

import argparse
import json
import os
from pathlib import Path

import uvicorn

from tz_ps_conductor import InvalidConfigError, get_config
from tz_ps_conductor.dependencies import ENV_VAR, build_default_document
from tz_ps_http.app import build_app
from tz_ps_http.config import GRACEFUL_SHUTDOWN_SECONDS, HttpServerConfig
from tz_ps_http.cross_site import build_cross_site_policy
from tz_ps_http.mcp import find_mcp_own_address, is_mcp_served


def main(argv: list[str] | None = None) -> None:
    parser = argparse.ArgumentParser(prog="tz-ps-http")
    parser.add_argument(
        "--root", type=Path, help="the storage root, laid over the default config file"
    )
    parser.add_argument("--warehouse-url", help="a PostgreSQL warehouse; needs --root")
    args = parser.parse_args(argv)
    configure_storage(parser, root=args.root, warehouse_url=args.warehouse_url)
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


def configure_storage(
    parser: argparse.ArgumentParser, *, root: Path | None, warehouse_url: str | None
) -> None:
    """Must run before anything reads config. As ``tz-ps-conductor serve --root`` does,
    the default file keeps every other setting, ``mcp.enabled`` included."""
    if root is None:
        if warehouse_url is not None:
            parser.error("--warehouse-url needs --root")
        return
    if ENV_VAR in os.environ:
        parser.error(f"--root cannot be used while {ENV_VAR} is set; set it in that document")
    storage: dict[str, object] = {"root_path": str(root.expanduser().resolve())}
    if warehouse_url is not None:
        storage.update(warehouse_kind="POSTGRESQL", warehouse_settings={"url": warehouse_url})
    try:
        document = build_default_document({"storage": storage})
    except InvalidConfigError as exc:
        parser.error(str(exc))
    os.environ[ENV_VAR] = json.dumps(document)


if __name__ == "__main__":
    main()
