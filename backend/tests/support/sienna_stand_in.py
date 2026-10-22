"""A stand-in for the Sienna solver runtime, so a scenario can make the runtime fail, hang,
block or ignore a signal without Julia.

``install`` puts it where provisioning puts Julia, under a home, with the depot and a
stamped sysimage that ``find_runtime`` checks, so the Sienna solver starts it as it starts
Julia. Run as the runtime, it reads what to do from the file ``behaviour`` in the
directory ``STATE_VARIABLE`` names, records how it was started in ``launch.json`` there,
and then behaves.
"""

from __future__ import annotations

import hashlib
import json
import os
import signal
import subprocess
import sys
import time
import tomllib
from pathlib import Path
from typing import Any, Final

STATE_VARIABLE: Final = "TZ_PS_SIENNA_STAND_IN"
LAUNCH: Final = "launch.json"
HEARTBEAT: Final = "heartbeat"
CHILD_HEARTBEAT: Final = "child-heartbeat"
RELEASE: Final = "release"
LAST_LINES: Final = ("ERROR: LoadError: the stand-in failed", "Stacktrace: [1] main()")
OBJECTIVE: Final = 42.0
_BEAT_SECONDS: Final = 0.02
_CHILD_BEATS: Final = """
import sys, time
while True:
    with open(sys.argv[1], "a") as file:
        file.write(".")
    time.sleep(0.02)
"""
_VERSIONS: Final = {
    "PowerSystems": {"version": "5.10.0", "git_tree_sha1": "0" * 40},
    "PowerOperationsModels": {"version": "0.1.0", "git_tree_sha1": "1" * 40},
}


def install(home: Path, state: Path, behaviour: str) -> None:
    """Imported by the tests only: the runtime half below runs with nothing of Composer."""
    from tz_ps_solver_sienna.pins import read_pins
    from tz_ps_solver_sienna.runtime import PROJECT, RuntimeLayout, encode_version_slug

    layout = RuntimeLayout.build_for_user_home(home)
    julia = layout.build_julia_path(read_pins().julia_version)
    julia.parent.mkdir(parents=True, exist_ok=True)
    julia.write_text(
        f'#!/bin/sh\nexec "{sys.executable}" "{Path(__file__).resolve()}" "$@"\n',
        encoding="utf-8",
    )
    julia.chmod(0o755)
    with (PROJECT / "Manifest.toml").open("rb") as file:
        deps = tomllib.load(file)["deps"]
    for name, (entry,) in deps.items():
        if "git-tree-sha1" in entry:
            slug = encode_version_slug(entry["uuid"], entry["git-tree-sha1"])
            (layout.depot / "packages" / name / slug).mkdir(parents=True, exist_ok=True)
    layout.sysimage.parent.mkdir(parents=True, exist_ok=True)
    layout.sysimage.write_bytes(b"stand-in")
    digest = hashlib.sha256((PROJECT / "Manifest.toml").read_bytes()).hexdigest()
    layout.sysimage_stamp.write_text(digest, encoding="utf-8")
    state.mkdir(parents=True, exist_ok=True)
    (state / "behaviour").write_text(behaviour, encoding="utf-8")


def read_launch(state: Path) -> dict[str, Any]:
    launch: dict[str, Any] = json.loads((state / LAUNCH).read_text(encoding="utf-8"))
    return launch


def _phase(name: str) -> None:
    print(f"::phase {name}", flush=True)


def _record_launch(state: Path, run_directory: Path) -> None:
    launch = {
        "argv": sys.argv[1:],
        "run_directory": str(run_directory),
        "files": sorted(path.name for path in run_directory.iterdir()),
        "mode": run_directory.stat().st_mode & 0o777,
        "pid": os.getpid(),
        "process_group": os.getpgid(0),
        "parent": os.getppid(),
        "params": json.loads((run_directory / "params.json").read_text(encoding="utf-8")),
    }
    staged = state / f"{LAUNCH}.part"
    staged.write_text(json.dumps(launch), encoding="utf-8")
    staged.replace(state / LAUNCH)


def _write_result(run_directory: Path, status: str, highs_status: str) -> None:
    result = {
        "status": status,
        "highs_model_status": highs_status,
        "objective": OBJECTIVE if status == "OPTIMAL" else None,
        "solve_time": 0.25,
        "versions": _VERSIONS,
    }
    (run_directory / "result.json").write_text(json.dumps(result), encoding="utf-8")


def _write_no_outputs(run_directory: Path) -> None:
    import pandas as pd

    frame = pd.DataFrame(
        {
            "component_type": pd.Series([], dtype="string"),
            "component_name": pd.Series([], dtype="string"),
            "attribute": pd.Series([], dtype="string"),
            "timestep_index": pd.Series([], dtype="int32"),
            "value": pd.Series([], dtype="float64"),
        }
    )
    frame.to_parquet(run_directory / "results.parquet", index=False)


def _beat(heartbeat: Path) -> None:
    while True:
        with heartbeat.open("a") as file:
            file.write(".")
        time.sleep(_BEAT_SECONDS)


def _print_the_start() -> None:
    _phase("started")
    for name, version in _VERSIONS.items():
        print(name, version["version"], version["git_tree_sha1"], flush=True)


def _solve(run_directory: Path, state: Path) -> int:
    _print_the_start()
    _phase("built")
    _phase("solving")
    print("Running HiGHS 1.12.0 (stand-in): iteration 1", flush=True)
    _phase("writing")
    _write_result(run_directory, "OPTIMAL", "kHighsModelStatusOptimal")
    _write_no_outputs(run_directory)
    _phase("done")
    return 0


def _log_then_wait(run_directory: Path, state: Path) -> int:
    _print_the_start()
    _phase("built")
    _phase("solving")
    print("Running HiGHS 1.12.0 (stand-in): iteration 1", flush=True)
    while not (state / RELEASE).exists():
        time.sleep(_BEAT_SECONDS)
    _phase("writing")
    _write_result(run_directory, "OPTIMAL", "kHighsModelStatusOptimal")
    _write_no_outputs(run_directory)
    _phase("done")
    return 0


def _find_infeasible(run_directory: Path, state: Path) -> int:
    _print_the_start()
    _phase("built")
    _phase("solving")
    _phase("writing")
    _write_result(run_directory, "INFEASIBLE", "kHighsModelStatusInfeasible")
    _phase("done")
    return 2


def _exit_before_results(run_directory: Path, state: Path) -> int:
    _print_the_start()
    for line in LAST_LINES:
        print(line, file=sys.stderr, flush=True)
    return 1


def _run_out_of_memory(run_directory: Path, state: Path) -> int:
    _print_the_start()
    _phase("built")
    _phase("solving")
    print("OutOfMemoryError()", file=sys.stderr, flush=True)
    return 4


def _hang_while_building(run_directory: Path, state: Path) -> int:
    _print_the_start()
    _beat(state / HEARTBEAT)
    return 1


def _hang_while_writing(run_directory: Path, state: Path) -> int:
    _print_the_start()
    _phase("built")
    _phase("solving")
    _phase("writing")
    _beat(state / HEARTBEAT)
    return 1


def _block_while_solving(run_directory: Path, state: Path) -> int:
    _print_the_start()
    _phase("built")
    _phase("solving")
    _beat(state / HEARTBEAT)
    return 1


def _start_a_child_then_block(run_directory: Path, state: Path) -> int:
    subprocess.Popen([sys.executable, "-c", _CHILD_BEATS, str(state / CHILD_HEARTBEAT)])
    return _block_while_solving(run_directory, state)


def _ignore_sigterm_then_block(run_directory: Path, state: Path) -> int:
    signal.signal(signal.SIGTERM, signal.SIG_IGN)
    return _block_while_solving(run_directory, state)


_BEHAVIOURS: Final = {
    "solves it": _solve,
    "logs then waits for a release": _log_then_wait,
    "finds it infeasible": _find_infeasible,
    "exits before writing results": _exit_before_results,
    "runs out of memory": _run_out_of_memory,
    "hangs while building the model": _hang_while_building,
    "hangs while writing results": _hang_while_writing,
    "blocks in the solving phase": _block_while_solving,
    "starts a child process and blocks in the solving phase": _start_a_child_then_block,
    "ignores SIGTERM and blocks in the solving phase": _ignore_sigterm_then_block,
}

BEHAVIOURS: Final = tuple(_BEHAVIOURS)


def main() -> int:
    state = Path(os.environ[STATE_VARIABLE])
    run_directory = Path(sys.argv[-1])
    _record_launch(state, run_directory)
    behaviour = (state / "behaviour").read_text(encoding="utf-8")
    return _BEHAVIOURS[behaviour](run_directory, state)


if __name__ == "__main__":
    sys.exit(main())
