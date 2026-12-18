from __future__ import annotations

import json
import os
import shutil
import subprocess
import sys
import threading
from collections import deque
from collections.abc import Iterator, Mapping, Sequence
from contextlib import ExitStack, contextmanager
from dataclasses import dataclass, field
from pathlib import Path
from typing import IO, Any, override

import coverage
import httpx2
from tz_ps_testing.paths import BACKEND

from tests.support.waits import TIMEOUT_SECONDS, wait_until

_CONFIG_VARIABLE = "TZ_PS_CONDUCTOR_CONFIG"
_CHECK_RELEASES_VARIABLE = "TZ_PS_CONDUCTOR_CHECK_RELEASES"
_LISTENING = "listening"
_OUTPUT_LINES_KEPT = 200
_OUTPUT_END_SECONDS = 1.0

_OUTPUT_BY_ORIGIN: dict[str, _Output] = {}


class ServerStartError(Exception):
    pass


@dataclass(frozen=True)
class ConductorServer:
    url: str
    pid: int
    storage: Mapping[str, object]
    _output: _Output = field(repr=False, compare=False)

    def build_output_note(self) -> str:
        self._output.wait_for_end()
        return _build_output_note(self._output)


class _Output:
    """Reads the server's output to its end on a thread of its own, so a full pipe never
    blocks the server, and keeps the tail for an error message."""

    def __init__(self, stream: IO[str]) -> None:
        self.url: str | None = None
        self._lines: deque[str] = deque(maxlen=_OUTPUT_LINES_KEPT)
        self._thread = threading.Thread(target=self._read, args=(stream,), daemon=True)
        self._thread.start()

    @property
    def text(self) -> str:
        return "".join(self._lines)

    def wait_for_end(self) -> None:
        """Waits for the reader to reach the end of the stream, so the tail holds the
        lines still in the pipe and a last line that carries no newline."""
        self._thread.join(_OUTPUT_END_SECONDS)

    def _read(self, stream: IO[str]) -> None:
        for line in stream:
            self._lines.append(line)
            if self.url is None:
                self.url = _parse_listening_url(line)


def _parse_listening_url(line: str) -> str | None:
    try:
        event = json.loads(line)
    except ValueError:
        return None
    if isinstance(event, dict) and event.get("event") == _LISTENING:
        url = event.get("url")
        return None if url is None else str(url)
    return None


@contextmanager
def start_server(
    storage: Mapping[str, object],
    config: Mapping[str, object] | None = None,
    *,
    command: Sequence[str] | None = None,
    ending_signal: int | None = None,
) -> Iterator[ConductorServer]:
    """Starts `tz-ps-conductor serve` on the warehouse `storage` names, on a free port, and
    stops it by closing its standard input, so it exits as the desktop app stops it.
    `config` adds sections to the server's config file, and `command` runs another program in
    its place, which must serve the same way. `ending_signal` is the signal the test ends the
    server with itself: the server may then end by that signal, but never with an error code,
    such as the code of a stop that overran its deadline."""
    process = subprocess.Popen(
        _build_command(command),
        cwd=BACKEND,
        env=_build_environment(storage, config or {}),
        stdin=subprocess.PIPE,
        stdout=subprocess.PIPE,
        stderr=subprocess.STDOUT,
        text=True,
        encoding="utf-8",
        errors="replace",
    )
    assert process.stdout is not None
    output = _Output(process.stdout)
    try:
        wait_until(
            lambda: output.url is not None or process.poll() is not None,
            "tz-ps-conductor serve to listen",
        )
        if output.url is None:
            raise ServerStartError(
                f"tz-ps-conductor serve exited with {process.returncode}:\n{output.text}"
            )
        _OUTPUT_BY_ORIGIN[_build_origin(httpx2.URL(output.url))] = output
        yield ConductorServer(url=output.url, pid=process.pid, storage=storage, _output=output)
    finally:
        if output.url is not None:
            _OUTPUT_BY_ORIGIN.pop(_build_origin(httpx2.URL(output.url)), None)
        _stop(process, output)
    # After the finally, so it never hides an error the scenario raised. A stop that
    # overran its deadline exits non-zero and would otherwise pass as a clean stop.
    if process.returncode not in _build_clean_exit_codes(ending_signal):
        raise AssertionError(
            f"tz-ps-conductor serve exited with {process.returncode} when stopped:\n{output.text}"
        )


def _build_clean_exit_codes(ending_signal: int | None) -> set[int]:
    if ending_signal is None:
        return {0}
    # Windows has no signals: os.kill ends the process with the number as its exit code.
    return {0, ending_signal if os.name == "nt" else -ending_signal}


def build_server_client(base_url: str) -> httpx2.Client:
    """Its timeout is the suite's hang guard, not httpx2's five seconds, and a timeout of a
    request that is not streamed carries the tail of the server's output."""
    return _ServerClient(base_url=base_url, timeout=TIMEOUT_SECONDS)


class _ServerClient(httpx2.Client):
    @override
    def send(self, request: httpx2.Request, **arguments: Any) -> httpx2.Response:
        try:
            return super().send(request, **arguments)
        except httpx2.TimeoutException as error:
            url = error.request.url
            error.add_note(_build_request_timeout_note(_find_output(url), url))
            raise


def _build_origin(url: httpx2.URL) -> str:
    return str(url.join("/"))


def _build_request_timeout_note(output: _Output | None, url: httpx2.URL) -> str:
    if output is None:
        return f"no server started by start_server answers {url}"
    return _build_output_note(output)


def _find_output(url: httpx2.URL) -> _Output | None:
    return _OUTPUT_BY_ORIGIN.get(_build_origin(url))


def _build_output_note(output: _Output) -> str:
    return f"the server's last {_OUTPUT_LINES_KEPT} lines of output:\n{output.text}"


def _build_command(command: Sequence[str] | None) -> list[str]:
    if command is not None:
        return list(command)
    return [_find_executable(), "serve", "--no-open", "--stop-on-stdin-close"]


def _find_executable() -> str:
    found = shutil.which("tz-ps-conductor", path=str(Path(sys.executable).parent))
    if found is None:
        raise ServerStartError(f"no tz-ps-conductor beside {sys.executable}")
    return found


def _build_environment(
    storage: Mapping[str, object], config: Mapping[str, object]
) -> dict[str, str]:
    environment = {
        name: value
        for name, value in os.environ.items()
        if name not in {_CHECK_RELEASES_VARIABLE, "COVERAGE_PROCESS_START", "COVERAGE_FILE"}
    }
    environment[_CONFIG_VARIABLE] = json.dumps(
        {
            "storage": dict(storage),
            "http_server": {"host": "127.0.0.1", "port": 0},
            "logging": {"file": None},
            "updates": {"check_releases": False},
            **config,
        }
    )
    environment.update(_build_coverage_environment())
    return environment


def _build_coverage_environment() -> dict[str, str]:
    """The server measures itself only when this process is measured, and writes its data
    beside this process's, where pytest-cov combines it. `parallel = true` in
    pyproject.toml gives each server a data file of its own."""
    measuring = coverage.Coverage.current()
    if measuring is None:
        return {}
    config_file = measuring.config.config_file or str(BACKEND / "pyproject.toml")
    return {
        "COVERAGE_PROCESS_START": str(Path(config_file).resolve()),
        "COVERAGE_FILE": str(Path(measuring.config.data_file).resolve()),
    }


def _stop(process: subprocess.Popen[str], output: _Output) -> None:
    if process.stdin is not None:
        process.stdin.close()
    try:
        wait_until(lambda: process.poll() is not None, "tz-ps-conductor serve to stop")
    except AssertionError as error:
        # The kill ends the stream, so the reader can reach the output's last line.
        _kill_if_running(process)
        output.wait_for_end()
        # Nothing else prints the server's output when it does not stop.
        error.add_note(_build_output_note(output))
        raise
    finally:
        _kill_if_running(process)


def _kill_if_running(process: subprocess.Popen[str]) -> None:
    if process.poll() is None:
        process.kill()
        process.wait()


class OwnServers:
    def __init__(self, stack: ExitStack) -> None:
        self._stack = stack

    def start(self, storage: Mapping[str, object]) -> ConductorServer:
        return self._stack.enter_context(start_server(storage))
