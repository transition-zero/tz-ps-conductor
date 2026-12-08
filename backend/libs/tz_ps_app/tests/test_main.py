from __future__ import annotations

import contextlib
import ipaddress
import json
import logging
import os
import re
import signal
import socket
import subprocess
import sys
import threading
import time
import urllib.error
import urllib.parse
import urllib.request
import webbrowser
from collections.abc import Callable, Iterator
from pathlib import Path
from typing import Any, NamedTuple

import psutil
import pytest
import uvicorn
from embedded_postgres.postgres_server import PostgresServer
from fastapi.testclient import TestClient
from tz_ps_app import __main__ as app_main
from tz_ps_app.__main__ import (
    ROOT_IN_USE_EXIT_CODE,
    STOP_DEADLINE_SECONDS,
    STOP_OVERRAN_EXIT_CODE,
    build_parser,
    build_url,
    configure_run,
    main,
)
from tz_ps_http.config import GRACEFUL_SHUTDOWN_SECONDS, HttpServerConfig
from tz_ps_http.mcp import McpConfig
from tz_ps_http.mcp import config as mcp_settings
from tz_ps_ports import MeasuresWritten
from tz_ps_testing.postgresql import build_server_url, create_test_database, run_embedded_server
from uvicorn.config import STARTUP_FAILURE

from tz_ps_conductor.dependencies import (
    DEFAULT_CONFIG_DIRECTORY,
    DEFAULT_CONFIG_FILENAME,
    ENV_VAR,
)

_STARTUP_TIMEOUT_SECONDS = 60.0
_REQUEST_TIMEOUT_SECONDS = 10.0
_SHUTDOWN_TIMEOUT_SECONDS = 30.0
_DEADLINE_SLACK_SECONDS = 5.0


@pytest.fixture
def _unset_config_variable(monkeypatch: pytest.MonkeyPatch) -> None:
    # Set before it is deleted, so the teardown also removes what configure_run writes.
    monkeypatch.setenv(ENV_VAR, "")
    monkeypatch.delenv(ENV_VAR)


@pytest.mark.usefixtures("_unset_config_variable")
def test_serve_mounts_mcp_only_when_it_is_enabled_on_a_loopback_host(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    # Arrange
    http = HttpServerConfig()
    mcp_config = McpConfig(enabled=False)
    seen: list[object] = []

    def get_config(config_type: type[object]) -> object:
        if config_type is HttpServerConfig:
            return http
        if config_type is McpConfig:
            return mcp_config
        raise AssertionError(config_type)

    def capture(*, allowed_origins: object, serves_mcp: object, **_: object) -> None:
        seen.append(serves_mcp)
        raise RuntimeError("stop")

    monkeypatch.setattr(app_main, "get_config", get_config)
    monkeypatch.setattr(mcp_settings, "get_config", get_config)
    monkeypatch.setattr(app_main, "start_root_lock", lambda: None)
    monkeypatch.setattr(app_main, "build_app", capture)

    # Act
    with pytest.raises(RuntimeError, match="stop"):
        main(["serve", "--no-open"])

    # Assert
    assert seen[-1] is False

    # Act
    mcp_config.enabled = True
    with pytest.raises(RuntimeError, match="stop"):
        main(["serve", "--no-open"])

    # Assert
    assert seen[-1] is True

    # Act
    http.host = "0.0.0.0"
    with pytest.raises(RuntimeError, match="stop"):
        main(["serve", "--no-open"])

    # Assert
    assert seen[-1] is False


@pytest.mark.usefixtures("_unset_config_variable")
def test_serve_marks_mcp_for_its_own_port_when_the_config_asks(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    # Arrange
    http = HttpServerConfig(host="0.0.0.0")
    mcp_config = McpConfig(enabled=True, own_port=True)

    built: list[object] = []

    def get_config(config_type: type[object]) -> object:
        if config_type is HttpServerConfig:
            return http
        if config_type is McpConfig:
            return mcp_config
        raise AssertionError(config_type)

    def build(*, serves_mcp: object, mcp_own_address: object, **_: object) -> object:
        assert serves_mcp is False
        built.append(mcp_own_address)
        return object()

    monkeypatch.setattr(app_main, "get_config", get_config)
    monkeypatch.setattr(mcp_settings, "get_config", get_config)
    monkeypatch.setattr(app_main, "start_root_lock", lambda: None)
    monkeypatch.setattr(app_main, "build_app", build)
    monkeypatch.setattr(app_main, "_set_lifespan_startup_reporting", lambda app: None)
    monkeypatch.setattr(uvicorn.Server, "run", lambda self: setattr(self, "started", True))

    # Act
    main(["serve", "--no-open"])

    # Assert
    assert built == [("127.0.0.1", 8081)]


def test_serve_accepts_its_options(tmp_path: Path) -> None:
    args = build_parser().parse_args(
        ["serve", "--root", str(tmp_path), "--port", "9123", "--no-open"]
    )

    assert (args.root, args.port, args.no_open) == (tmp_path, 9123, True)


def test_no_command_prints_usage_and_exits_2(
    capsys: pytest.CaptureFixture[str],
) -> None:
    with pytest.raises(SystemExit) as exit_info:
        main([])

    assert exit_info.value.code == 2
    assert "usage: tz-ps-conductor" in capsys.readouterr().err


def _refuse_to_serve(server: uvicorn.Server) -> None:
    raise AssertionError("the run started a server")


def test_root_is_refused_when_the_config_variable_is_set(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    monkeypatch.setenv(ENV_VAR, "{}")
    monkeypatch.setattr(uvicorn.Server, "run", _refuse_to_serve)

    with pytest.raises(SystemExit) as exit_info:
        main(["serve", "--root", str(tmp_path), "--no-open"])

    assert exit_info.value.code == 2
    assert ENV_VAR in capsys.readouterr().err
    assert os.environ[ENV_VAR] == "{}"


@pytest.mark.usefixtures("_unset_config_variable")
def test_root_and_port_become_the_config_for_the_run(tmp_path: Path) -> None:
    configure_run(build_parser(), root=tmp_path, port=9123)

    assert json.loads(os.environ[ENV_VAR]) == {
        "storage": {"root_path": str(tmp_path.resolve())},
        "http_server": {"port": 9123},
    }


def _write_default_config(text: str) -> Path:
    directory = Path(DEFAULT_CONFIG_DIRECTORY).expanduser()
    directory.mkdir(parents=True, exist_ok=True)
    path = directory / DEFAULT_CONFIG_FILENAME
    path.write_text(text, encoding="utf-8")
    return path


_DEFAULT_DOCUMENT: dict[str, dict[str, object]] = {
    "storage": {"root_path": "/from-file", "warehouse_kind": "NON_VERSIONED"},
    "logging": {"file": {"path": "/logs/conductor.log"}},
    "http_server": {"host": "0.0.0.0", "port": 8081},
}


@pytest.mark.usefixtures("_unset_config_variable")
def test_root_overlays_the_default_config_file(isolated_home: Path, tmp_path: Path) -> None:
    _write_default_config(json.dumps(_DEFAULT_DOCUMENT))

    configure_run(build_parser(), root=tmp_path)

    expected = {**_DEFAULT_DOCUMENT}
    expected["storage"] = {
        **_DEFAULT_DOCUMENT["storage"],
        "root_path": str(tmp_path.resolve()),
    }
    assert json.loads(os.environ[ENV_VAR]) == expected


@pytest.mark.usefixtures("_unset_config_variable")
def test_port_overlays_the_default_config_file(isolated_home: Path) -> None:
    _write_default_config(json.dumps(_DEFAULT_DOCUMENT))

    configure_run(build_parser(), root=None, port=9123)

    expected = {**_DEFAULT_DOCUMENT}
    expected["http_server"] = {**_DEFAULT_DOCUMENT["http_server"], "port": 9123}
    assert json.loads(os.environ[ENV_VAR]) == expected


@pytest.mark.usefixtures("_unset_config_variable")
def test_a_default_config_file_that_is_not_json_is_refused(
    isolated_home: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    path = _write_default_config("{not json")

    with pytest.raises(SystemExit) as exit_info:
        configure_run(build_parser(), root=None, port=9123)

    err = capsys.readouterr().err
    assert exit_info.value.code == 2
    assert repr(str(path)) in err
    assert ENV_VAR not in err
    assert ENV_VAR not in os.environ


@pytest.mark.usefixtures("_unset_config_variable")
def test_a_default_config_file_that_is_not_json_is_refused_without_a_flag(
    isolated_home: Path,
    monkeypatch: pytest.MonkeyPatch,
    capsys: pytest.CaptureFixture[str],
) -> None:
    path = _write_default_config("{not json")
    monkeypatch.setattr(uvicorn.Server, "run", _refuse_to_serve)

    with pytest.raises(SystemExit) as exit_info:
        main(["serve", "--no-open"])

    err = capsys.readouterr().err
    assert exit_info.value.code == 2
    assert repr(str(path)) in err
    assert ENV_VAR not in err


@pytest.mark.usefixtures("_unset_config_variable")
@pytest.mark.parametrize(
    ("document", "flags"),
    [(None, ["--port", "-1"]), ({"http_server": {"port": -1}}, [])],
    ids=["flag", "config"],
)
def test_a_negative_port_is_refused_before_serving(
    isolated_home: Path,
    monkeypatch: pytest.MonkeyPatch,
    capsys: pytest.CaptureFixture[str],
    document: dict[str, object] | None,
    flags: list[str],
) -> None:
    # Arrange
    if document is not None:
        _write_default_config(json.dumps(document))
    opened: list[str] = []
    monkeypatch.setattr(uvicorn.Server, "run", _refuse_to_serve)
    monkeypatch.setattr(webbrowser, "open", opened.append)

    # Act
    with pytest.raises(SystemExit) as exit_info:
        main(["serve", *flags])

    # Assert
    assert exit_info.value.code == 2
    assert "'http_server'" in capsys.readouterr().err
    assert opened == []


@pytest.mark.usefixtures("_unset_config_variable")
def test_root_expands_a_tilde(isolated_home: Path) -> None:
    configure_run(build_parser(), root=Path("~/data"))

    stored = json.loads(os.environ[ENV_VAR])["storage"]["root_path"]
    assert stored == str((isolated_home / "data").resolve())


@pytest.mark.parametrize(
    ("host", "url"),
    [
        ("0.0.0.0", "http://127.0.0.1:8080/"),
        ("::", "http://[::1]:8080/"),
        ("::1", "http://[::1]:8080/"),
        ("127.0.0.1", "http://127.0.0.1:8080/"),
        ("composer.local", "http://composer.local:8080/"),
    ],
)
def test_the_url_names_a_reachable_host(host: str, url: str) -> None:
    assert build_url(host, 8080) == url


def _find_free_port() -> int:
    with socket.socket() as probe:
        probe.bind(("127.0.0.1", 0))
        port: int = probe.getsockname()[1]
        return port


def _build_process_group_options() -> dict[str, Any]:
    if sys.platform == "win32":
        return {"creationflags": subprocess.CREATE_NEW_PROCESS_GROUP}
    return {}


# STATUS_CONTROL_C_EXIT: how Windows reports a process an interrupt ended.
_INTERRUPTED_STATUS = 0xC000013A if sys.platform == "win32" else -signal.SIGINT


def _interrupt(process: subprocess.Popen[bytes]) -> None:
    # CTRL_BREAK_EVENT is the one console signal Windows delivers to a process group,
    # and uvicorn shuts down gracefully on its SIGBREAK.
    if sys.platform == "win32":
        process.send_signal(signal.CTRL_BREAK_EVENT)
    else:
        process.send_signal(signal.SIGINT)


def _read_when_up(
    url: str,
    process: subprocess.Popen[bytes],
    request_timeout: float = _REQUEST_TIMEOUT_SECONDS,
) -> int:
    deadline = time.monotonic() + _STARTUP_TIMEOUT_SECONDS
    while time.monotonic() < deadline and process.poll() is None:
        try:
            with urllib.request.urlopen(url, timeout=request_timeout) as response:
                status: int = response.status
                return status
        except (urllib.error.URLError, ConnectionError, TimeoutError):
            time.sleep(0.2)
    raise AssertionError(f"nothing answered {url}")


def test_read_when_up_retries_an_answer_slower_than_the_request_timeout() -> None:
    # Arrange
    response = b"HTTP/1.1 200 OK\r\nContent-Length: 0\r\nConnection: close\r\n\r\n"
    listener = socket.create_server(("127.0.0.1", 0))
    # Closing a socket from another thread does not wake a blocked accept on Linux, so
    # the loop polls a stop event instead.
    listener.settimeout(0.1)
    port: int = listener.getsockname()[1]
    stop = threading.Event()

    def answer() -> None:
        first = True
        while not stop.is_set():
            try:
                connection, _ = listener.accept()
            except TimeoutError:
                continue
            except OSError:
                return
            connection.settimeout(None)
            with connection:
                connection.recv(4096)
                if first:
                    time.sleep(1.5)
                    first = False
                with contextlib.suppress(OSError):
                    connection.sendall(response)

    server = threading.Thread(target=answer, daemon=True)
    server.start()
    process = subprocess.Popen([sys.executable, "-c", "import time; time.sleep(60)"])

    # Act
    try:
        status = _read_when_up(f"http://127.0.0.1:{port}/", process, request_timeout=0.5)
    finally:
        process.kill()
        process.wait()
        stop.set()
        server.join(timeout=5)
        listener.close()

    # Assert
    assert status == 200
    assert not server.is_alive()


class _Served(NamedTuple):
    process: subprocess.Popen[bytes]
    port: int
    root: Path
    output: Path


@pytest.fixture
def served(tmp_path: Path) -> Iterator[_Served]:
    port = _find_free_port()
    root = tmp_path / "root"
    output = tmp_path / "output.txt"
    environment = {name: value for name, value in os.environ.items() if name != ENV_VAR}
    command = ["serve", "--no-open", "--port", str(port), "--root", str(root)]
    # A file, not a pipe: startup writes more than a pipe buffers, and a full pipe blocks
    # the server before it answers.
    with output.open("wb") as sink:
        process = subprocess.Popen(
            [sys.executable, "-m", "tz_ps_app", *command],
            env=environment,
            stdout=sink,
            stderr=subprocess.STDOUT,
            **_build_process_group_options(),
        )
    try:
        yield _Served(process, port, root, output)
    finally:
        if process.poll() is None:
            process.kill()
            process.wait()


def test_an_open_request_does_not_hold_shutdown_while_mcp_is_served(
    start_serve: Callable[..., _Process], tmp_path: Path
) -> None:
    # Arrange
    root = tmp_path / "root"
    served = start_serve(
        None,
        config={
            "storage": {"root_path": str(root)},
            "http_server": {"port": 0},
            "mcp": {"enabled": True},
        },
    )
    url = _read_listening_url(served)
    port = urllib.parse.urlsplit(url).port
    assert port is not None
    held = socket.create_connection(("127.0.0.1", port))
    held.sendall(b"POST /api/projects HTTP/1.1\r\nHost: 127.0.0.1\r\nContent-Length: 100\r\n\r\n")

    # Act
    _interrupt(served.process)
    try:
        returncode = served.process.wait(timeout=GRACEFUL_SHUTDOWN_SECONDS + 10)
    finally:
        held.close()

    # Assert
    # uvicorn re-raises the interrupt once shutdown has finished, so the status is the signal.
    assert returncode == _INTERRUPTED_STATUS
    written = _read_log_file(root)
    assert "timeout graceful shutdown exceeded" in written
    assert "Application shutdown complete." in written


def test_serve_answers_and_stops_cleanly(served: _Served) -> None:
    status = _read_when_up(f"http://127.0.0.1:{served.port}/", served.process)
    _interrupt(served.process)
    served.process.wait(timeout=_SHUTDOWN_TIMEOUT_SECONDS)

    output = served.output.read_text(encoding="utf-8", errors="replace")
    assert status == 200
    assert f"Serving Conductor at http://127.0.0.1:{served.port}/" in output
    assert "INFO uvicorn.error Application shutdown complete." in _read_log_file(served.root)


def _read_log_file(root: Path) -> str:
    return (root / "logs" / "tz-ps-conductor.log").read_text(encoding="utf-8")


@pytest.mark.usefixtures("_unset_config_variable")
@pytest.mark.parametrize(
    ("enabled", "expected"), [(False, None), (True, GRACEFUL_SHUTDOWN_SECONDS)]
)
def test_serve_bounds_shutdown_only_while_it_serves_mcp(
    isolated_home: Path, monkeypatch: pytest.MonkeyPatch, enabled: bool, expected: int | None
) -> None:
    # Arrange
    _write_default_config(json.dumps({"mcp": {"enabled": enabled}}))
    served: list[uvicorn.Server] = []

    def _capture(server: uvicorn.Server) -> None:
        served.append(server)
        server.started = True

    monkeypatch.setattr(uvicorn.Server, "run", _capture)

    # Act
    main(["serve", "--no-open"])

    # Assert
    assert served[0].config.timeout_graceful_shutdown == expected


@pytest.mark.usefixtures("_unset_config_variable")
def test_serve_allows_the_configured_origins(
    isolated_home: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    # Arrange
    origin = "https://example.github.io"
    _write_default_config(json.dumps({"http_server": {"allowed_origins": [origin]}}))
    served: list[Any] = []

    def _capture(server: uvicorn.Server) -> None:
        served.append(server.config.app)
        server.started = True

    monkeypatch.setattr(uvicorn.Server, "run", _capture)

    # Act
    main(["serve", "--no-open"])

    # Assert
    response = TestClient(served[0]).options(
        "/api/projects",
        headers={"Origin": origin, "Access-Control-Request-Method": "GET"},
    )
    assert response.headers["access-control-allow-origin"] == origin


@pytest.mark.usefixtures("_unset_config_variable")
def test_serve_refuses_another_host_and_a_write_from_another_site(
    isolated_home: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    # Arrange
    served: list[Any] = []

    def _capture(server: uvicorn.Server) -> None:
        served.append(server.config.app)
        server.started = True

    monkeypatch.setattr(uvicorn.Server, "run", _capture)

    # Act
    main(["serve", "--no-open"])

    # Assert
    client = TestClient(served[0], base_url="http://127.0.0.1:8080")
    rebound = client.get("/api/projects", headers={"Host": "evil.example"})
    cross_site = client.post(
        "/api/projects", json={"name": "a"}, headers={"Origin": "https://evil.example"}
    )
    assert (rebound.status_code, cross_site.status_code) == (421, 403)


class _Process(NamedTuple):
    process: subprocess.Popen[bytes]
    stdout: Path
    stderr: Path

    def read_stdout(self) -> str:
        return self.stdout.read_text(encoding="utf-8", errors="replace")

    def read_stderr(self) -> str:
        return self.stderr.read_text(encoding="utf-8", errors="replace")


@pytest.fixture
def start_serve(tmp_path: Path) -> Iterator[Callable[..., _Process]]:
    started: list[_Process] = []
    environment = {name: value for name, value in os.environ.items() if name != ENV_VAR}

    def start(root: Path | None, *flags: str, config: dict[str, Any] | None = None) -> _Process:
        name = f"serve-{len(started)}"
        stdout, stderr = tmp_path / f"{name}.out", tmp_path / f"{name}.err"
        # Files, not pipes: startup writes more than a pipe buffers, and a full pipe blocks
        # the server before it answers.
        root_flags = [] if root is None else ["--root", str(root)]
        env = environment if config is None else {**environment, ENV_VAR: json.dumps(config)}
        with stdout.open("wb") as out, stderr.open("wb") as err:
            process = subprocess.Popen(
                [
                    sys.executable,
                    "-m",
                    "tz_ps_app",
                    "serve",
                    "--no-open",
                    *root_flags,
                    *flags,
                ],
                env=env,
                stdin=subprocess.PIPE,
                stdout=out,
                stderr=err,
                **_build_process_group_options(),
            )
        started.append(_Process(process, stdout, stderr))
        return started[-1]

    yield start
    for each in started:
        if each.process.poll() is None:
            each.process.kill()
            each.process.wait()


def _read_listening_url(served: _Process) -> str:
    deadline = time.monotonic() + _STARTUP_TIMEOUT_SECONDS
    while time.monotonic() < deadline and served.process.poll() is None:
        for line in served.read_stdout().splitlines():
            if line.startswith("{"):
                report = json.loads(line)
                if report.get("event") == "listening":
                    url: str = report["url"]
                    return url
        time.sleep(0.1)
    raise AssertionError(f"no listening line reported:\n{served.read_stderr()}")


def _read_status(url: str) -> int:
    with urllib.request.urlopen(url, timeout=5) as response:
        status: int = response.status
        return status


def test_serve_on_port_0_reports_a_url_that_answers(
    start_serve: Callable[..., _Process], tmp_path: Path
) -> None:
    # Arrange
    served = start_serve(tmp_path / "root", "--port", "0")

    # Act
    url = _read_listening_url(served)

    # Assert
    assert not url.endswith(":0/")
    assert _read_status(f"{url}api/projects") == 200
    assert f"Serving Conductor at {url}" in served.read_stdout()


def test_serve_on_a_host_name_reports_the_address_it_bound(
    start_serve: Callable[..., _Process], tmp_path: Path
) -> None:
    # Arrange
    _write_default_config(json.dumps({"http_server": {"host": "localhost"}}))
    served = start_serve(tmp_path / "root", "--port", "0")

    # Act
    url = _read_listening_url(served)

    # Assert
    host = urllib.parse.urlsplit(url).hostname
    assert host is not None
    assert ipaddress.ip_address(host).is_loopback
    assert _read_status(f"{url}api/projects") == 200


def test_closing_stdin_stops_serve_and_dbos_cleanly(
    start_serve: Callable[..., _Process], tmp_path: Path
) -> None:
    # Arrange
    root = tmp_path / "root"
    served = start_serve(root, "--port", "0", "--stop-on-stdin-close")
    _read_listening_url(served)
    assert served.process.stdin is not None

    # Act
    served.process.stdin.close()
    returncode = served.process.wait(timeout=_SHUTDOWN_TIMEOUT_SECONDS)

    # Assert
    assert returncode == 0
    written = _read_log_file(root)
    assert "INFO dbos DBOS successfully shut down" in written
    assert "INFO uvicorn.error Application shutdown complete." in written


def test_serve_records_its_url_while_it_runs_and_removes_it_when_it_stops(
    start_serve: Callable[..., _Process], tmp_path: Path
) -> None:
    # Arrange
    root = tmp_path / "root"
    served = start_serve(root, "--port", "0", "--stop-on-stdin-close")
    url = _read_listening_url(served)
    record = root / "state" / "served-url.json"
    written = json.loads(record.read_text(encoding="utf-8"))
    assert written["url"] == url
    # A venv's python.exe on Windows is a launcher, and the server is its child.
    assert served.process.pid in {written["pid"], psutil.Process(written["pid"]).ppid()}
    assert served.process.stdin is not None

    # Act
    served.process.stdin.close()
    served.process.wait(timeout=_SHUTDOWN_TIMEOUT_SECONDS)

    # Assert
    assert not record.exists()


@contextlib.contextmanager
def _freeze(server: PostgresServer) -> Iterator[None]:
    # The postmaster first, so it forks no backend after its children are listed.
    pid = server.get_pid()
    assert pid is not None
    postmaster = psutil.Process(pid)
    frozen: list[psutil.Process] = []
    try:
        postmaster.suspend()
        frozen.append(postmaster)
        if sys.platform != "win32":
            # SIGSTOP lands asynchronously; a fork still in flight would escape the listing.
            # A suspended process on Windows never reports itself stopped.
            stopped_by = time.monotonic() + _STARTUP_TIMEOUT_SECONDS
            while postmaster.status() != psutil.STATUS_STOPPED:
                assert time.monotonic() < stopped_by, "the postmaster did not stop"
                time.sleep(0.01)
        for process in postmaster.children(recursive=True):
            with contextlib.suppress(psutil.NoSuchProcess):
                process.suspend()
                frozen.append(process)
        yield
    finally:
        for process in frozen:
            with contextlib.suppress(psutil.NoSuchProcess):
                process.resume()


def test_closing_stdin_stops_serve_while_its_postgresql_warehouse_does_not_answer(
    start_serve: Callable[..., _Process], tmp_path: Path
) -> None:
    # Arrange
    with run_embedded_server() as server:
        database = create_test_database(build_server_url(server))
        served = start_serve(
            None,
            "--stop-on-stdin-close",
            config={
                "storage": {
                    "root_path": str(tmp_path / "root"),
                    "warehouse_kind": "POSTGRESQL",
                    "warehouse_settings": {"url": next(database)},
                },
                "http_server": {"host": "127.0.0.1", "port": 0},
            },
        )
        _read_listening_url(served)
        assert served.process.stdin is not None

        with _freeze(server):
            # Act
            served.process.stdin.close()
            with contextlib.suppress(subprocess.TimeoutExpired):
                served.process.wait(timeout=STOP_DEADLINE_SECONDS + _DEADLINE_SLACK_SECONDS)

            # Assert
            assert served.process.poll() == STOP_OVERRAN_EXIT_CODE
    assert "ERROR tz_ps_app.__main__ the stop took longer than" in _read_log_file(tmp_path / "root")


def test_serve_reports_listening_as_one_json_event_on_stdout(
    start_serve: Callable[..., _Process], tmp_path: Path
) -> None:
    # Arrange
    served = start_serve(tmp_path / "root", "--port", "0")

    # Act
    url = _read_listening_url(served)

    # Assert
    events = [json.loads(line) for line in served.read_stdout().splitlines() if line[:1] == "{"]
    assert events == [{"event": "listening", "url": url}]


def test_serve_writes_no_line_in_uvicorns_own_format(
    start_serve: Callable[..., _Process], tmp_path: Path
) -> None:
    # Arrange
    served = start_serve(tmp_path / "root", "--port", "0")

    # Act
    _read_listening_url(served)

    # Assert
    assert re.findall(r"^[A-Z]+: +.*$", served.read_stderr(), re.MULTILINE) == []


def test_serve_on_a_bound_port_exits_with_the_startup_code_and_says_the_port_is_taken(
    start_serve: Callable[..., _Process], tmp_path: Path
) -> None:
    # Arrange
    with socket.socket() as holder:
        holder.bind(("127.0.0.1", 0))
        holder.listen()
        port = holder.getsockname()[1]

        # Act
        refused = start_serve(
            None,
            config={
                "storage": {"root_path": str(tmp_path / "root")},
                "http_server": {"host": "127.0.0.1", "port": port},
            },
        )
        returncode = refused.process.wait(timeout=_STARTUP_TIMEOUT_SECONDS)

    # Assert
    assert returncode == STARTUP_FAILURE
    # desktop/src/supervisor.ts's PORT_TAKEN.
    assert re.search(r"error while attempting to bind on address", refused.read_stderr())


def test_a_bound_port_is_reported_as_a_startup_failed_event(
    start_serve: Callable[..., _Process], tmp_path: Path
) -> None:
    # Arrange
    with socket.socket() as holder:
        holder.bind(("127.0.0.1", 0))
        holder.listen()
        port = holder.getsockname()[1]

        # Act
        refused = start_serve(
            None,
            config={
                "storage": {"root_path": str(tmp_path / "root")},
                "http_server": {"host": "127.0.0.1", "port": port},
            },
        )
        returncode = refused.process.wait(timeout=_STARTUP_TIMEOUT_SECONDS)

    # Assert
    assert returncode == STARTUP_FAILURE
    failure = _read_startup_failed(refused)
    assert failure["reason"] == "OSError"
    assert str(port) in failure["detail"]


def test_a_second_serve_on_the_same_root_is_refused(
    start_serve: Callable[..., _Process], tmp_path: Path
) -> None:
    # Arrange
    root = tmp_path / "root"
    _read_listening_url(start_serve(root, "--port", "0"))

    # Act
    second = start_serve(root, "--port", "0")
    returncode = second.process.wait(timeout=_STARTUP_TIMEOUT_SECONDS)

    # Assert
    assert returncode == ROOT_IN_USE_EXIT_CODE
    error = second.read_stderr()
    assert str(root.resolve()) in error
    assert "already running" in error


def test_a_storage_root_that_cannot_be_created_fails_startup_with_the_uvicorn_code(
    start_serve: Callable[..., _Process], tmp_path: Path
) -> None:
    # Arrange
    blocker = tmp_path / "a-file"
    blocker.write_text("", encoding="utf-8")
    root = blocker / "root"

    # Act
    refused = start_serve(root, "--port", "0")
    returncode = refused.process.wait(timeout=_STARTUP_TIMEOUT_SECONDS)

    # Assert
    assert returncode == STARTUP_FAILURE
    error = refused.read_stderr()
    assert "cannot use the storage root" in error
    assert "Traceback" not in error


def test_a_killed_serve_leaves_its_root_free(
    start_serve: Callable[..., _Process], tmp_path: Path
) -> None:
    # Arrange
    root = tmp_path / "root"
    first = start_serve(root, "--port", "0")
    _read_listening_url(first)
    first.process.kill()
    first.process.wait()

    # Act
    url = _read_listening_url(start_serve(root, "--port", "0"))

    # Assert
    assert _read_status(f"{url}api/projects") == 200


def _read_startup_failed(refused: _Process) -> dict[str, Any]:
    events = [json.loads(line) for line in refused.read_stdout().splitlines() if line[:1] == "{"]
    assert [event["event"] for event in events] == ["startup-failed"]
    failure: dict[str, Any] = events[0]
    return failure


def test_a_wrong_git_path_is_reported_as_a_startup_failed_event(
    start_serve: Callable[..., _Process], tmp_path: Path
) -> None:
    # Arrange
    missing = tmp_path / "no-such-git"
    config = {
        "storage": {
            "root_path": str(tmp_path / "root"),
            "warehouse_settings": {"git_path": str(missing)},
        },
        "http_server": {"port": 0},
    }

    # Act
    refused = start_serve(None, config=config)
    returncode = refused.process.wait(timeout=_STARTUP_TIMEOUT_SECONDS)

    # Assert
    assert returncode == STARTUP_FAILURE
    failure = _read_startup_failed(refused)
    assert failure["reason"] == "GitNotInstalledError"
    assert str(missing) in failure["detail"]


def test_an_unwritable_root_is_reported_as_a_startup_failed_event(
    start_serve: Callable[..., _Process], tmp_path: Path
) -> None:
    # Arrange
    blocker = tmp_path / "a-file"
    blocker.write_text("", encoding="utf-8")

    # Act
    refused = start_serve(blocker / "root", "--port", "0")
    returncode = refused.process.wait(timeout=_STARTUP_TIMEOUT_SECONDS)

    # Assert
    assert returncode == STARTUP_FAILURE
    failure = _read_startup_failed(refused)
    assert failure["reason"] in {"NotADirectoryError", "FileExistsError"}
    assert repr(str(blocker))[:-1] in failure["detail"]


def test_a_root_another_process_holds_is_reported_as_a_startup_failed_event(
    start_serve: Callable[..., _Process], tmp_path: Path
) -> None:
    # Arrange
    root = tmp_path / "root"
    _read_listening_url(start_serve(root, "--port", "0"))

    # Act
    second = start_serve(root, "--port", "0")
    returncode = second.process.wait(timeout=_STARTUP_TIMEOUT_SECONDS)

    # Assert
    assert returncode == ROOT_IN_USE_EXIT_CODE
    failure = _read_startup_failed(second)
    assert failure["reason"] == "StorageRootInUseError"
    assert str(root.resolve()) in failure["detail"]


@pytest.mark.usefixtures("_unset_config_variable")
def test_a_build_app_failure_is_reported_as_a_startup_failed_event(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    # Arrange
    def _refuse(*, allowed_origins: object, serves_mcp: object, **_: object) -> None:
        raise RuntimeError("no app today")

    monkeypatch.setattr(app_main, "build_app", _refuse)

    # Act
    with pytest.raises(RuntimeError):
        main(["serve", "--no-open", "--port", "0", "--root", str(tmp_path / "root")])

    # Assert
    lines = [line for line in capsys.readouterr().out.splitlines() if line[:1] == "{"]
    assert [json.loads(line) for line in lines] == [
        {"event": "startup-failed", "reason": "RuntimeError", "detail": "no app today"}
    ]


@pytest.mark.usefixtures("_unset_config_variable")
def test_a_server_construction_failure_is_reported_as_a_startup_failed_event(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    # Arrange
    def _refuse(*args: object, **kwargs: object) -> None:
        raise OSError("no server today")

    monkeypatch.setattr(app_main, "_ReportingServer", _refuse)

    # Act
    with pytest.raises(OSError, match="no server today"):
        main(["serve", "--no-open", "--port", "0", "--root", str(tmp_path / "root")])

    # Assert
    lines = [line for line in capsys.readouterr().out.splitlines() if line[:1] == "{"]
    assert [json.loads(line) for line in lines] == [
        {"event": "startup-failed", "reason": "OSError", "detail": "no server today"}
    ]


@pytest.mark.usefixtures("_unset_config_variable")
def test_the_seed_refuses_a_root_a_server_holds(
    start_serve: Callable[..., _Process],
    tmp_path: Path,
    capsys: pytest.CaptureFixture[str],
) -> None:
    # Arrange
    root = tmp_path / "root"
    _read_listening_url(start_serve(root, "--port", "0"))

    # Act
    with pytest.raises(SystemExit) as refused:
        main(["seed", "--root", str(root)])

    # Assert
    assert refused.value.code == ROOT_IN_USE_EXIT_CODE
    assert str(root.resolve()) in capsys.readouterr().err


@pytest.mark.usefixtures("_unset_config_variable")
def test_backfill_measures_reports_how_many_runs_gained_measures(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    # Arrange
    written = [MeasuresWritten("run-1", ("supply",)), MeasuresWritten("run-2", ())]
    monkeypatch.setattr(app_main, "run_measures_backfill", lambda: written)

    # Act
    main(["backfill-measures", "--root", str(tmp_path)])

    # Assert
    assert capsys.readouterr().out == "Added measures to 1 run(s)\n"


@pytest.mark.usefixtures("_unset_config_variable")
def test_backfill_measures_names_each_run_that_failed_and_exits_1(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    # Arrange
    written = [MeasuresWritten("run-1", (), "OSError: disk full")]
    monkeypatch.setattr(app_main, "run_measures_backfill", lambda: written)

    # Act
    with pytest.raises(SystemExit) as exit_info:
        main(["backfill-measures", "--root", str(tmp_path)])

    # Assert
    assert exit_info.value.code == app_main.BACKFILL_FAILED_EXIT_CODE
    assert "run-1 gained no measures: OSError: disk full" in capsys.readouterr().err


def test_a_served_url_that_cannot_be_recorded_is_logged_not_raised(
    tmp_path: Path, caplog: pytest.LogCaptureFixture
) -> None:
    # Arrange
    state = tmp_path / "state"
    # A file in the state folder's place, which mkdir cannot make a folder of.
    state.write_text("", encoding="utf-8")

    # Act
    with caplog.at_level(logging.WARNING, logger="tz_ps_app.__main__"):
        app_main._write_served_url_or_warn(state, "http://127.0.0.1:61234/")

    # Assert
    assert "was not recorded" in caplog.text
