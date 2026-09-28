from __future__ import annotations

import json
import os
import signal
import socket
import subprocess
import sys
import time
import urllib.error
import urllib.request
from collections.abc import Iterator
from pathlib import Path
from typing import Any, NamedTuple

import pytest
import uvicorn
from tz_ps_app.__main__ import build_parser, configure_run, main

from tz_ps_composer.dependencies import ENV_VAR

_STARTUP_TIMEOUT_SECONDS = 60.0
_SHUTDOWN_TIMEOUT_SECONDS = 30.0


@pytest.fixture
def _unset_config_variable(monkeypatch: pytest.MonkeyPatch) -> None:
    # Set before it is deleted, so the teardown also removes what configure_run writes.
    monkeypatch.setenv(ENV_VAR, "")
    monkeypatch.delenv(ENV_VAR)


def test_serve_accepts_its_options(tmp_path: Path) -> None:
    args = build_parser().parse_args(
        ["serve", "--root", str(tmp_path), "--port", "9123", "--no-open"]
    )

    assert (args.root, args.port, args.no_open) == (tmp_path, 9123, True)


def test_no_command_prints_usage_and_exits_2(capsys: pytest.CaptureFixture[str]) -> None:
    with pytest.raises(SystemExit) as exit_info:
        main([])

    assert exit_info.value.code == 2
    assert "usage: tz-ps-composer" in capsys.readouterr().err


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


@pytest.mark.usefixtures("_unset_config_variable")
def test_no_override_leaves_the_config_variable_unset() -> None:
    configure_run(build_parser(), root=None, port=None)

    assert ENV_VAR not in os.environ


def _find_free_port() -> int:
    with socket.socket() as probe:
        probe.bind(("127.0.0.1", 0))
        port: int = probe.getsockname()[1]
        return port


def _build_process_group_options() -> dict[str, Any]:
    if sys.platform == "win32":
        return {"creationflags": subprocess.CREATE_NEW_PROCESS_GROUP}
    return {}


def _interrupt(process: subprocess.Popen[bytes]) -> None:
    # CTRL_BREAK_EVENT is the one console signal Windows delivers to a process group,
    # and uvicorn shuts down gracefully on its SIGBREAK.
    if sys.platform == "win32":
        process.send_signal(signal.CTRL_BREAK_EVENT)
    else:
        process.send_signal(signal.SIGINT)


def _read_when_up(url: str, process: subprocess.Popen[bytes]) -> int:
    deadline = time.monotonic() + _STARTUP_TIMEOUT_SECONDS
    while time.monotonic() < deadline and process.poll() is None:
        try:
            with urllib.request.urlopen(url, timeout=1) as response:
                status: int = response.status
                return status
        except (urllib.error.URLError, ConnectionError):
            time.sleep(0.2)
    raise AssertionError(f"nothing answered {url}")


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


def test_serve_answers_and_stops_cleanly(served: _Served) -> None:
    status = _read_when_up(f"http://127.0.0.1:{served.port}/", served.process)
    _interrupt(served.process)
    served.process.wait(timeout=_SHUTDOWN_TIMEOUT_SECONDS)

    output = served.output.read_text(encoding="utf-8", errors="replace")
    assert status == 200
    assert f"Serving Composer at http://127.0.0.1:{served.port}/" in output
    assert "Application shutdown complete." in output
    assert (served.root / "logs" / "tz-ps-composer.log").is_file()
