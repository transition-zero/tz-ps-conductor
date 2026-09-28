from __future__ import annotations

import argparse
import json
import os
import sys
import threading
import time
import webbrowser
from collections.abc import Sequence
from pathlib import Path

import uvicorn
from tz_ps_http.config import HttpServerConfig
from uvicorn.config import STARTUP_FAILURE

from tz_ps_app.app import build_app
from tz_ps_composer import get_config
from tz_ps_composer.dependencies import ENV_VAR

_STARTUP_POLL_SECONDS = 0.1


def main(argv: Sequence[str] | None = None) -> None:
    parser = build_parser()
    args = parser.parse_args(argv)
    args.run(parser, args)


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(prog="tz-ps-composer")
    commands = parser.add_subparsers(dest="command", metavar="command", required=True)

    serve_parser = commands.add_parser("serve", help="serve the app and its API on one port")
    serve_parser.add_argument("--root", type=Path, help="the storage root for this run")
    serve_parser.add_argument("--port", type=int, help="the port for this run")
    serve_parser.add_argument("--no-open", action="store_true", help="do not open a browser")
    serve_parser.set_defaults(run=serve)
    return parser


def configure_run(
    parser: argparse.ArgumentParser, *, root: Path | None, port: int | None = None
) -> None:
    """Must run before anything reads config, which is read once per process."""
    overrides: dict[str, dict[str, object]] = {}
    if root is not None:
        overrides["storage"] = {"root_path": str(root.resolve())}
    if port is not None:
        overrides["http_server"] = {"port": port}
    if not overrides:
        return
    if ENV_VAR in os.environ:
        flags = " and ".join(
            flag for flag, value in (("--root", root), ("--port", port)) if value is not None
        )
        parser.error(f"{flags} cannot be used while {ENV_VAR} is set; set it in that document")
    os.environ[ENV_VAR] = json.dumps(overrides)


def serve(parser: argparse.ArgumentParser, args: argparse.Namespace) -> None:
    configure_run(parser, root=args.root, port=args.port)
    http_server = get_config(HttpServerConfig)
    url = f"http://{http_server.host}:{http_server.port}/"
    server = uvicorn.Server(
        uvicorn.Config(build_app(), host=http_server.host, port=http_server.port)
    )
    print(f"Serving Composer at {url}", flush=True)
    if not args.no_open:
        threading.Thread(target=_open_when_started, args=(server, url), daemon=True).start()
    server.run()
    if not server.started:
        sys.exit(STARTUP_FAILURE)


def _open_when_started(server: uvicorn.Server, url: str) -> None:
    while not server.started:
        if server.should_exit:
            return
        time.sleep(_STARTUP_POLL_SECONDS)
    webbrowser.open(url)


if __name__ == "__main__":
    main()
