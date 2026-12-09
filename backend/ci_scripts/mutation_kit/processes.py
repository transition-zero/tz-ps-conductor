from __future__ import annotations

import os
import signal
import subprocess
import time
from collections.abc import Mapping, Sequence
from dataclasses import dataclass
from functools import cache
from pathlib import Path

# mutmut stops its workers and saves what it has on SIGINT; this is how long it may take.
_STOP_GRACE_SECONDS = 120.0
KIT_PARENT = Path(__file__).resolve().parents[1]


@dataclass(frozen=True)
class Finished:
    exit_code: int
    is_stopped: bool


def run_until(
    command: Sequence[str],
    *,
    cwd: Path,
    env: Mapping[str, str],
    deadline: float,
    stdout: int | None = None,
) -> Finished:
    """``deadline`` is a ``time.monotonic()`` value."""
    process = subprocess.Popen(list(command), cwd=cwd, env=dict(env), stdout=stdout)
    try:
        return Finished(process.wait(timeout=max(deadline - time.monotonic(), 0)), False)
    except subprocess.TimeoutExpired:
        return Finished(_stop(process), True)


def _stop(process: subprocess.Popen[bytes]) -> int:
    process.send_signal(signal.SIGINT)
    try:
        return process.wait(timeout=_STOP_GRACE_SECONDS)
    except subprocess.TimeoutExpired:
        process.kill()
        return process.wait()


def inherit_environment() -> dict[str, str]:
    """``PYTEST_ADDOPTS`` is left out: a ``-n`` in it loads xdist into mutmut's forked
    pytest, which macOS aborts."""
    return {name: value for name, value in os.environ.items() if name != "PYTEST_ADDOPTS"}


def build_environment(
    first_on_path: Sequence[Path], variables: Mapping[str, str] | None = None
) -> dict[str, str]:
    """The kit's own folder joins the path so ``-p mutation_kit.pytest_plugin`` imports."""
    inherited = os.environ.get("PYTHONPATH", "")
    paths = [str(path) for path in (*first_on_path, KIT_PARENT)] + (
        [inherited] if inherited else []
    )
    return inherit_environment() | dict(variables or {}) | {"PYTHONPATH": os.pathsep.join(paths)}


@cache
def get_interpreter(command: tuple[str, ...], root: Path) -> Path:
    """The project's own Python, asked of ``command`` once, from the settings folder: run
    from inside mutmut's copy, ``uv run`` would take the copied pyproject.toml for a project."""
    completed = subprocess.run(
        [*command, "python", "-c", "import sys; print(sys.executable)"],
        cwd=root,
        capture_output=True,
        text=True,
        check=True,
    )
    return Path(completed.stdout.strip())
