from __future__ import annotations

import argparse
import json
import logging
import os
import signal
import socket
import sys
import threading
import webbrowser
from collections.abc import AsyncIterator, Iterator, Sequence
from contextlib import asynccontextmanager, contextmanager
from pathlib import Path
from typing import Any, override

import uvicorn
from fastapi import FastAPI
from tz_ps_demo_data import DEMO_PROJECT
from tz_ps_http.config import GRACEFUL_SHUTDOWN_SECONDS, HttpServerConfig
from tz_ps_http.cross_site import build_cross_site_policy
from tz_ps_http.mcp import (
    MCP_OWN_PORT,
    build_state_path,
    discard_served_url,
    find_mcp_own_address,
    find_served_url,
    is_mcp_on_its_own_port,
    is_mcp_served,
    write_served_url,
)
from uvicorn.config import STARTUP_FAILURE

from tz_ps_app.app import build_app
from tz_ps_app.mcp_proxy import (
    BackendUnreachableError,
    HostNotAllowedError,
    McpNotServedError,
    build_mcp_url,
    run_proxy,
)
from tz_ps_conductor import (
    InvalidConfigError,
    SeedResult,
    StorageRootInUseError,
    get_config,
    run_measures_backfill,
    start_root_lock,
    stop_persistence,
    stop_root_lock,
    stop_runner,
    write_demo_project,
)
from tz_ps_conductor.dependencies import ENV_VAR, build_default_document

if sys.platform == "win32":
    import ctypes
    import msvcrt

CONFIG_ERROR_EXIT_CODE = 2
ROOT_IN_USE_EXIT_CODE = 4
BACKFILL_FAILED_EXIT_CODE = 1
SEED_FOUND_NO_DEMO_DATA_EXIT_CODE = 1
SEED_FOUND_NO_DEMO_DATA_EXIT_CODE = 1
MCP_PROXY_FAILED_EXIT_CODE = 1
STOP_OVERRAN_EXIT_CODE = 5
STOP_DEADLINE_SECONDS = 15.0
_STOP_LOG_WAIT_SECONDS = 2.0
_STDIN_CHUNK_BYTES = 1 << 16
_STD_INPUT_HANDLE = -10
_LOOPBACK_HOSTS = {"0.0.0.0": "127.0.0.1", "::": "::1"}

# Not __name__: run as `python -m tz_ps_app`, as the desktop app runs it, that is
# "__main__", which no logging config names.
logger = logging.getLogger("tz_ps_app.__main__")


def main(argv: Sequence[str] | None = None) -> None:
    parser = build_parser()
    args = parser.parse_args(argv)
    try:
        args.run(parser, args)
    except InvalidConfigError as exc:
        parser.exit(CONFIG_ERROR_EXIT_CODE, f"{parser.prog}: error: {exc}\n")
    except StorageRootInUseError as exc:
        parser.exit(ROOT_IN_USE_EXIT_CODE, f"{parser.prog}: error: {exc}\n")


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(
        prog="tz-ps-conductor",
        epilog=(
            f"exit codes: {CONFIG_ERROR_EXIT_CODE} the config or the flags are refused; "
            f"{ROOT_IN_USE_EXIT_CODE} another process holds the storage root; "
            f"{STOP_OVERRAN_EXIT_CODE} serve did not stop within {STOP_DEADLINE_SECONDS:.0f} "
            "seconds of its standard input closing"
        ),
    )
    commands = parser.add_subparsers(dest="command", metavar="command", required=True)

    serve_parser = commands.add_parser("serve", help="serve the app and its API on one port")
    serve_parser.add_argument("--root", type=Path, help="the storage root for this run")
    serve_parser.add_argument("--port", type=int, help="the port for this run")
    serve_parser.add_argument("--no-open", action="store_true", help="do not open a browser")
    serve_parser.add_argument(
        "--stop-on-stdin-close",
        action="store_true",
        help="shut down cleanly when standard input closes, for a supervising process",
    )
    serve_parser.set_defaults(run=serve)

    seed_parser = commands.add_parser("seed", help="create the demo project to explore")
    seed_parser.add_argument("--root", type=Path, help="the storage root for this run")
    seed_parser.set_defaults(run=run_seed)

    backfill_parser = commands.add_parser(
        "backfill-measures",
        help="give old runs the measures they lack, as the server does when it starts",
    )
    backfill_parser.add_argument("--root", type=Path, help="the storage root for this run")
    backfill_parser.set_defaults(run=run_backfill_measures)

    mcp_parser = commands.add_parser(
        "mcp",
        help="connect an AI client that starts MCP servers as a command to a running Conductor",
    )
    mcp_parser.add_argument(
        "--url",
        help="where Conductor serves, by default the URL the running Conductor recorded, "
        "or else the config's host and port",
    )
    mcp_parser.add_argument(
        "--root", type=Path, help="the storage root of the Conductor to connect to"
    )
    mcp_parser.set_defaults(run=run_mcp_proxy)
    return parser


def configure_run(
    parser: argparse.ArgumentParser, *, root: Path | None, port: int | None = None
) -> None:
    """Must run before anything reads config, which is read once per process. The flags
    are laid over the default config file, which the variable would otherwise hide."""
    overrides: dict[str, dict[str, object]] = {}
    if root is not None:
        overrides["storage"] = {"root_path": str(root.expanduser().resolve())}
    if port is not None:
        overrides["http_server"] = {"port": port}
    if not overrides:
        return
    if ENV_VAR in os.environ:
        flags = " and ".join(
            flag for flag, value in (("--root", root), ("--port", port)) if value is not None
        )
        parser.error(f"{flags} cannot be used while {ENV_VAR} is set; set it in that document")
    try:
        document = build_default_document(overrides)
    except InvalidConfigError as exc:
        parser.error(str(exc))
    os.environ[ENV_VAR] = json.dumps(document)


def serve(parser: argparse.ArgumentParser, args: argparse.Namespace) -> None:
    configure_run(parser, root=args.root, port=args.port)
    with _record_startup_failure():
        # Taken here as well as in the app's lifespan, so a refusal is one line, not a
        # startup traceback, and comes before the port is bound.
        try:
            start_root_lock()
        except OSError as exc:
            _write_startup_failed(exc)
            parser.exit(
                STARTUP_FAILURE,
                f"{parser.prog}: error: cannot use the storage root: {exc}\n",
            )
        http_server = get_config(HttpServerConfig)
        serves_mcp = is_mcp_served(http_server.host)
        app = build_app(
            allowed_origins=http_server.allowed_origins,
            serves_mcp=serves_mcp,
            mcp_own_address=find_mcp_own_address(),
            cross_site=build_cross_site_policy(http_server),
        )
        _set_lifespan_startup_reporting(app)
        server = _ReportingServer(
            uvicorn.Config(
                app,
                host=http_server.host,
                port=http_server.port,
                log_config=None,
                timeout_graceful_shutdown=GRACEFUL_SHUTDOWN_SECONDS if serves_mcp else None,
            ),
            open_browser=not args.no_open,
            state_path=build_state_path(),
        )
    if args.stop_on_stdin_close:
        watched = _detach_stdin()
        threading.Thread(
            target=_stop_when_stdin_closes, args=(server, watched), daemon=True
        ).start()
    if sys.platform == "win32":
        # uvicorn re-raises SIGBREAK after shutdown. Its default action ends the process
        # without Python's exit, and DuckDB crashes on that exit with an access violation.
        signal.signal(signal.SIGBREAK, signal.default_int_handler)
    server.run()
    if not server.started:
        sys.exit(STARTUP_FAILURE)


def _write_startup_failed(exc: BaseException) -> None:
    while isinstance(exc, BaseExceptionGroup):
        exc = exc.exceptions[0]
    event = {
        "event": "startup-failed",
        "reason": type(exc).__name__,
        "detail": str(exc),
    }
    print(json.dumps(event), flush=True)


@contextmanager
def _record_startup_failure() -> Iterator[None]:
    try:
        yield
    except Exception as exc:
        _write_startup_failed(exc)
        raise


def _set_lifespan_startup_reporting(app: FastAPI) -> None:
    """uvicorn logs a lifespan failure and drops the exception, so it is caught here.
    A failure at shutdown is not a start-up failure."""
    inner = app.router.lifespan_context

    @asynccontextmanager
    async def run_lifespan(app: FastAPI) -> AsyncIterator[Any]:
        started = False
        try:
            async with inner(app) as state:
                started = True
                yield state
        except Exception as exc:
            if not started:
                _write_startup_failed(exc)
            raise

    app.router.lifespan_context = run_lifespan


class _ReportingServer(uvicorn.Server):
    def __init__(self, config: uvicorn.Config, *, open_browser: bool, state_path: Path) -> None:
        super().__init__(config)
        self._open_browser = open_browser
        self._state_path = state_path

    @override
    async def startup(self, sockets: list[socket.socket] | None = None) -> None:
        # uvicorn logs a failed bind as the exception itself, then exits without raising it.
        bind_errors: list[OSError] = []

        def _record_bind_error(record: logging.LogRecord) -> bool:
            if isinstance(record.msg, OSError):
                bind_errors.append(record.msg)
            return True

        uvicorn_logger = logging.getLogger("uvicorn.error")
        uvicorn_logger.addFilter(_record_bind_error)
        try:
            await super().startup(sockets)
        except SystemExit:
            if bind_errors:
                _write_startup_failed(bind_errors[0])
            raise
        finally:
            uvicorn_logger.removeFilter(_record_bind_error)
        # The socket's own address, not the configured host: under port 0 a host that
        # resolves to two addresses gets a different port on each.
        address, port = self.servers[0].sockets[0].getsockname()[:2]
        url = build_url(address, port)
        # Before the report, so a reader of the report finds the record.
        _write_served_url_or_warn(self._state_path, url)
        print(f"Serving Conductor at {url}", flush=True)
        print(json.dumps({"event": "listening", "url": url}), flush=True)
        if self._open_browser:
            threading.Thread(target=webbrowser.open, args=(url,), daemon=True).start()

    @override
    async def shutdown(self, sockets: list[socket.socket] | None = None) -> None:
        # First, so no client finds a server that is stopping.
        discard_served_url(self._state_path)
        await super().shutdown(sockets)


def _write_served_url_or_warn(state_path: Path, url: str) -> None:
    """The record only helps the MCP bridge find this server, so a failure must not stop
    one that already listens."""
    try:
        write_served_url(state_path, url)
    except OSError as exc:
        logger.warning("the served URL was not recorded in %s: %s", state_path, exc)


def _detach_stdin() -> int:
    """Moves standard input to a private, uninheritable descriptor and puts the null
    device in its place, so every child, git included, inherits that instead. On Windows
    a child given the pipe hangs at start-up while the watcher's read is pending on it.
    """
    watched = os.dup(0)
    null = os.open(os.devnull, os.O_RDONLY)
    try:
        os.dup2(null, 0)
    finally:
        os.close(null)
    if sys.platform == "win32":
        # subprocess hands a child GetStdHandle's handle, not descriptor 0's.
        ctypes.windll.kernel32.SetStdHandle(_STD_INPUT_HANDLE, msvcrt.get_osfhandle(0))
    return watched


def _stop_when_stdin_closes(server: uvicorn.Server, watched: int) -> None:
    """Works where a signal cannot: Windows has no SIGTERM to send a child. A stop set
    during startup runs the lifespan's shutdown once startup finishes, unless startup and
    the stop together pass the deadline."""
    while os.read(watched, _STDIN_CHUNK_BYTES):
        pass
    server.should_exit = True
    deadline = threading.Timer(STOP_DEADLINE_SECONDS, _stop_process_now, args=(server,))
    deadline.daemon = True
    deadline.start()


def _stop_process_now(server: uvicorn.Server) -> None:
    """os._exit, as sys.exit on this thread would end only the thread. The log line gets
    a bounded wait: a handler stuck on a lock or a dead stderr must not hold the exit."""
    try:
        stage = "stop" if server.started else "startup and the stop"
        writer = threading.Thread(
            target=logger.error,
            args=(
                "the %s took longer than %.0f seconds, so the process is ending without finishing",
                stage,
                STOP_DEADLINE_SECONDS,
            ),
            daemon=True,
        )
        writer.start()
        writer.join(_STOP_LOG_WAIT_SECONDS)
    finally:
        os._exit(STOP_OVERRAN_EXIT_CODE)


def run_seed(parser: argparse.ArgumentParser, args: argparse.Namespace) -> None:
    """Takes the storage root, so it refuses while a server holds it; that server writes
    the demo project itself at its first start."""
    configure_run(parser, root=args.root)
    start_root_lock()
    try:
        result = write_demo_project()
    finally:
        stop_persistence()
        stop_root_lock()
    if result is SeedResult.FOUND_NO_DEMO_DATA:
        print("No demo networks were built, so nothing was written", file=sys.stderr)
        sys.exit(SEED_FOUND_NO_DEMO_DATA_EXIT_CODE)
    if result is SeedResult.WROTE_THE_DEMO_PROJECT:
        print(f"Created the {DEMO_PROJECT!r} project")
    else:
        print(f"The {DEMO_PROJECT!r} project already exists; left it as it is")


def run_backfill_measures(parser: argparse.ArgumentParser, args: argparse.Namespace) -> None:
    """Takes the storage root, so it refuses while a server holds it; that server already
    backfills at start-up."""
    configure_run(parser, root=args.root)
    start_root_lock()
    try:
        written = run_measures_backfill()
    finally:
        stop_runner()
        stop_persistence()
        stop_root_lock()
    gained = [result for result in written if result.measures]
    failed = [result for result in written if result.failure is not None]
    print(f"Added measures to {len(gained)} run(s)")
    for result in failed:
        print(f"Run {result.run_id} gained no measures: {result.failure}", file=sys.stderr)
    if failed:
        sys.exit(BACKFILL_FAILED_EXIT_CODE)


def run_mcp_proxy(parser: argparse.ArgumentParser, args: argparse.Namespace) -> None:
    """Holds no storage root: it only forwards to the server that holds one."""
    base_url = args.url
    if base_url is None:
        if is_mcp_on_its_own_port():
            base_url = build_url("127.0.0.1", MCP_OWN_PORT)
        elif (served_url := find_served_url(build_state_path(args.root))) is not None:
            base_url = served_url
        else:
            http_server = get_config(HttpServerConfig)
            if http_server.port == 0:
                parser.error("the config asks the OS for a port, so pass --url")
            base_url = build_url(http_server.host, http_server.port)
    try:
        run_proxy(build_mcp_url(base_url))
    except (BackendUnreachableError, HostNotAllowedError, McpNotServedError) as exc:
        parser.exit(MCP_PROXY_FAILED_EXIT_CODE, f"{parser.prog}: error: {exc}\n")


def build_url(host: str, port: int) -> str:
    """A wildcard is where the server listens, not an address a browser can reach. `::`
    maps to `::1`, not 127.0.0.1: an IPv6 wildcard socket is IPV6_V6ONLY here."""
    reachable = _LOOPBACK_HOSTS.get(host, host)
    if ":" in reachable:
        reachable = f"[{reachable}]"
    return f"http://{reachable}:{port}/"


if __name__ == "__main__":
    main()
