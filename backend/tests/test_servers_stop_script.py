from __future__ import annotations

import contextlib
import json
import os
import signal
import subprocess
import sys
from collections.abc import Callable, Iterator
from pathlib import Path
from typing import NamedTuple

import pytest
from tz_ps_testing.paths import REPOSITORY

_SCRIPT = REPOSITORY / "scripts" / "servers-stop.sh"

pytestmark = pytest.mark.skipif(
    sys.platform == "win32", reason="servers-stop.sh is a bash script, run on Linux and macOS"
)

# Stands in for lsof: answers FAKE_PID for the one port FAKE_PORT names, and nothing for
# the others, so the script reads a process the test owns rather than a real server.
_FAKE_LSOF = f"""#!{sys.executable}
import os, sys
if f"-tiTCP:{{os.environ['FAKE_PORT']}}" in sys.argv:
    print(os.environ["FAKE_PID"])
"""

# Stands in for docker: records each call's arguments and finds no container or network.
_FAKE_DOCKER = f"""#!{sys.executable}
import json, os, sys
with open(os.environ["FAKE_CALLS"], "a", encoding="utf-8") as calls:
    calls.write(json.dumps(sys.argv[1:]) + "\\n")
sys.exit(1)
"""

# `make dev` leads its group with a bare `make dev` and starts the recipe shell that holds
# the text the script looks for, so the leader below holds none of that text.
_SERVER_RECIPE = """
/bin/sh -c ": make -C backend serve; sleep 300" &
sleep 300
"""
_OTHER_RECIPE = "sleep 300"


class _ScriptRun(NamedTuple):
    returncode: int
    stderr: str
    calls: list[list[str]]


_StartProcessGroup = Callable[[str], "subprocess.Popen[bytes]"]


@pytest.fixture
def start_process_group(tmp_path: Path) -> Iterator[_StartProcessGroup]:
    started: list[subprocess.Popen[bytes]] = []

    def start(recipe: str) -> subprocess.Popen[bytes]:
        # A file, not `sh -c`, so the recipe's own text stays off the leader's command.
        script = tmp_path / f"recipe-{len(started)}.sh"
        script.write_text(recipe, encoding="utf-8")
        process = subprocess.Popen(["/bin/sh", str(script)], start_new_session=True)
        started.append(process)
        return process

    yield start
    for process in started:
        _stop_process_group(process)


def _stop_process_group(process: subprocess.Popen[bytes]) -> None:
    with contextlib.suppress(ProcessLookupError, PermissionError):
        os.killpg(process.pid, signal.SIGKILL)
    process.wait(timeout=30)


def _run_script(tmp_path: Path, pid: int, port: int) -> _ScriptRun:
    bin_dir = tmp_path / "bin"
    bin_dir.mkdir()
    _write_executable(bin_dir / "lsof", _FAKE_LSOF)
    _write_executable(bin_dir / "docker", _FAKE_DOCKER)
    # Without this the script's wait for the group to end would take its whole limit.
    _write_executable(bin_dir / "sleep", "#!/bin/sh\n")
    calls = tmp_path / "calls"
    process = subprocess.run(
        [str(_SCRIPT)],
        env={
            "PATH": f"{bin_dir}{os.pathsep}/usr/bin{os.pathsep}/bin",
            "FAKE_CALLS": str(calls),
            "FAKE_PID": str(pid),
            "FAKE_PORT": str(port),
        },
        cwd=tmp_path,
        capture_output=True,
        text=True,
        timeout=60,
    )
    lines = calls.read_text(encoding="utf-8").splitlines() if calls.exists() else []
    return _ScriptRun(process.returncode, process.stderr, [json.loads(line) for line in lines])


def _write_executable(path: Path, text: str) -> None:
    path.write_text(text, encoding="utf-8")
    path.chmod(0o755)


def test_it_terminates_the_group_of_a_development_server(
    tmp_path: Path, start_process_group: _StartProcessGroup
) -> None:
    # Arrange
    server = start_process_group(_SERVER_RECIPE)

    # Act
    run = _run_script(tmp_path, server.pid, 3000)

    # Assert
    assert run.returncode == 0
    assert server.wait(timeout=30) == -signal.SIGTERM


def test_it_leaves_a_port_held_by_another_program_alone(
    tmp_path: Path, start_process_group: _StartProcessGroup
) -> None:
    # Arrange
    other = start_process_group(_OTHER_RECIPE)

    # Act
    run = _run_script(tmp_path, other.pid, 5173)

    # Assert
    assert run.returncode == 0
    assert other.poll() is None
    assert f"Port 5173 is held by process {other.pid}" in run.stderr


def test_it_stops_the_postgresql_containers(
    tmp_path: Path, start_process_group: _StartProcessGroup
) -> None:
    # Arrange
    server = start_process_group(_SERVER_RECIPE)

    # Act
    run = _run_script(tmp_path, server.pid, 8080)

    # Assert
    assert ["container", "inspect", "conductor-app"] in run.calls
    assert ["container", "inspect", "conductor-db"] in run.calls
