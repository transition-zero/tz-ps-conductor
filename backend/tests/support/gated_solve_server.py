"""Serves the app with one solve held open, so a test can stop the server inside that solve.

Run from backend/: python -m tests.support.gated_solve_server <state_dir> <pass number>.

Each solve runs in a process of its own, as it does in the service. This module gives each
one a prepared solve that counts the solves the storage has seen and holds the solve when
the count reaches the gated pass. The hold writes a file first, so the test stops the server
while the solve runs and never races it.
"""

from __future__ import annotations

import functools
import os
import sys
import time
from collections.abc import Callable, Iterator, Mapping, Sequence
from contextlib import contextmanager
from dataclasses import replace
from pathlib import Path
from typing import Final
from unittest.mock import patch

from tz_ps_app.__main__ import STOP_DEADLINE_SECONDS
from tz_ps_app.__main__ import main as serve
from tz_ps_datawarehouse import StorageConfig
from tz_ps_ports import SolveRequestRecord
from tz_ps_runner import SolveProcessSettings
from tz_ps_runner.process_work import PreparedSolve, SolveProcessLog

from tests.acceptance.support.server import ConductorServer, start_server
from tests.support.served_workflow_runs import SHORT_TAKEOVER
from tz_ps_conductor import dependencies
from tz_ps_conductor.solve_process import build_prepared_solve

SOLVES: Final = "solves.log"

SENTINEL: Final = "solving.sentinel"

RELEASE: Final = "release.sentinel"

# How often a hold that waits for its release looks for the file.
_RELEASE_POLL_SECONDS: Final = 0.1

# Not __name__: this module is "__main__" in the server it starts.
_MODULE: Final = "tests.support.gated_solve_server"

_SERVE_ARGUMENTS: Final = ("serve", "--no-open", "--stop-on-stdin-close")

_UNTIL_RELEASED: Final = "until-released"

# A stop waits for the solve to answer, so a hold that outlasts the server's own stop
# deadline makes it exit non-zero. A third of that deadline is far more than the few
# requests the test sends between the file below and the stop.
_HELD_SECONDS: Final = STOP_DEADLINE_SECONDS / 3


@contextmanager
def start_a_server_that_holds_one_solve(
    storage: Mapping[str, object],
    state_dir: Path,
    gated_pass: int,
    config: Mapping[str, object] | None = None,
    *,
    is_held_until_released: bool = False,
    ending_signal: int | None = None,
) -> Iterator[ConductorServer]:
    """``state_dir`` holds the gate's files, so it goes outside the storage root. The hold
    means the stop always leaves a solve running, which keeps this server's beat, so the
    server that follows takes the run over on the short limit. ``config`` adds sections to
    the server's config file. With ``is_held_until_released`` the solve waits for
    ``release_the_solve`` instead of a time, and the stop of the server ends it.
    ``ending_signal`` is the signal the test ends the server with, as ``start_server``
    takes it."""
    state_dir.mkdir(parents=True, exist_ok=True)
    command = [sys.executable, "-m", _MODULE, str(state_dir), str(gated_pass)]
    if is_held_until_released:
        command.append(_UNTIL_RELEASED)
    with start_server(
        storage,
        {**SHORT_TAKEOVER, **(config or {})},
        command=command,
        ending_signal=ending_signal,
    ) as server:
        yield server


def is_a_solve_held(state_dir: Path) -> bool:
    return (state_dir / SENTINEL).exists()


def release_the_solve(state_dir: Path) -> None:
    (state_dir / RELEASE).write_text("released", encoding="utf-8")


def build_held_prepared_solve(
    storage: StorageConfig,
    state_dir: Path,
    gated_pass: int,
    is_held_until_released: bool,
    request: SolveRequestRecord,
    directory: Path,
    log: SolveProcessLog,
) -> PreparedSolve:
    """Runs in the solve process, which the server starts for one solve and no other work."""
    prepared = build_prepared_solve(storage, request, directory, log)
    _record_the_solve(state_dir)
    if _count_the_solves(state_dir) == gated_pass:
        (state_dir / SENTINEL).write_text("solving", encoding="utf-8")
        if is_held_until_released:
            while not (state_dir / RELEASE).exists():
                time.sleep(_RELEASE_POLL_SECONDS)
        else:
            time.sleep(_HELD_SECONDS)
    return prepared


def _record_the_solve(state_dir: Path) -> None:
    with (state_dir / SOLVES).open("a", encoding="utf-8") as solves:
        solves.write(f"{os.getpid()}\n")


def _count_the_solves(state_dir: Path) -> int:
    return len((state_dir / SOLVES).read_text(encoding="utf-8").splitlines())


def _build_held_settings(
    build: Callable[[StorageConfig], SolveProcessSettings],
    state_dir: Path,
    gated_pass: int,
    is_held_until_released: bool,
) -> Callable[[StorageConfig], SolveProcessSettings]:
    def build_settings(storage: StorageConfig) -> SolveProcessSettings:
        return replace(
            build(storage),
            build_prepared_solve=functools.partial(
                build_held_prepared_solve, storage, state_dir, gated_pass, is_held_until_released
            ),
        )

    return build_settings


def main(arguments: Sequence[str]) -> None:
    state_dir, gated_pass = Path(arguments[0]), int(arguments[1])
    is_held_until_released = arguments[2:] == [_UNTIL_RELEASED]
    settings = _build_held_settings(
        dependencies.build_solve_process_settings, state_dir, gated_pass, is_held_until_released
    )
    with patch.object(dependencies, "build_solve_process_settings", settings):
        serve(_SERVE_ARGUMENTS)


if __name__ == "__main__":
    main(sys.argv[1:])
