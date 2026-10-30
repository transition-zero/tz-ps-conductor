"""A stand-in for the Sienna solver runtime, so a scenario can make the runtime fail, hang,
block or ignore a signal without Julia.

``install`` puts it in a directory as ``bin/julia``, beside a ``depot`` holding the
runtime project's packages, so the Sienna solver starts it as it starts Julia once both are
on ``PATH`` and ``JULIA_DEPOT_PATH``. ``install_container_cli`` puts a ``docker`` there
instead, which holds the runtime image and runs the stand-in on the mounted run directory,
so the solver starts it as it starts a container. Run as the runtime, it reads what to do
from the file ``behaviour`` in the directory ``STATE_VARIABLE`` names, records how it was
started in ``launch.json`` there, and then behaves.
"""

from __future__ import annotations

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
CONTAINER_CALLS: Final = "container-calls.jsonl"
LEFT_CONTAINERS: Final = "left-containers"
_REFERENCE: Final = "reference"
_OOM_KILLED: Final = "oom-killed"
_KILLED_BY_ITS_LIMIT: Final = 137
"""How a container CLI reports a container that SIGKILL ended: 128 + 9."""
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


def build_julia_directory(directory: Path) -> Path:
    return directory / "bin"


def build_depot(directory: Path) -> Path:
    return directory / "depot"


def install(directory: Path, state: Path, behaviour: str) -> None:
    """Imported by the tests only: the runtime half below runs with nothing of Composer."""
    from tz_ps_solver_sienna.runtime import PROJECT, encode_version_slug

    julia = build_julia_directory(directory) / "julia"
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
            (build_depot(directory) / "packages" / name / slug).mkdir(parents=True, exist_ok=True)
    state.mkdir(parents=True, exist_ok=True)
    (state / "behaviour").write_text(behaviour, encoding="utf-8")


def build_container_cli_directory(directory: Path) -> Path:
    return directory / "container-bin"


def install_container_cli(directory: Path, state: Path, behaviour: str, reference: str) -> None:
    """``reference`` is the image the CLI holds, as ``image@digest``."""
    cli = build_container_cli_directory(directory) / "docker"
    cli.parent.mkdir(parents=True, exist_ok=True)
    cli.write_text(
        f'#!/bin/sh\nexec "{sys.executable}" "{Path(__file__).resolve()}" --container-cli "$@"\n',
        encoding="utf-8",
    )
    cli.chmod(0o755)
    state.mkdir(parents=True, exist_ok=True)
    (state / "behaviour").write_text(behaviour, encoding="utf-8")
    (state / _REFERENCE).write_text(reference, encoding="utf-8")


def read_container_calls(state: Path) -> list[list[str]]:
    calls = state / CONTAINER_CALLS
    if not calls.exists():
        return []
    return [json.loads(line) for line in calls.read_text(encoding="utf-8").splitlines()]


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


def _be_killed_by_the_memory_limit(run_directory: Path, state: Path) -> int:
    _print_the_start()
    _phase("built")
    _phase("solving")
    (state / _OOM_KILLED).touch()
    return _KILLED_BY_ITS_LIMIT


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
    "is killed by its container's memory limit": _be_killed_by_the_memory_limit,
}

BEHAVIOURS: Final = tuple(_BEHAVIOURS)


def _act_as_container_cli(arguments: list[str], state: Path) -> int:
    with (state / CONTAINER_CALLS).open("a", encoding="utf-8") as calls:
        calls.write(json.dumps(arguments) + "\n")
    reference = (state / _REFERENCE).read_text(encoding="utf-8")
    command = arguments[0]
    if command == "image":
        print(json.dumps([reference]))
    elif command == "inspect":
        print("true" if (state / _OOM_KILLED).exists() else "false")
    elif command == "ps":
        left = state / LEFT_CONTAINERS
        print(left.read_text(encoding="utf-8") if left.exists() else "")
    elif command == "run":
        return _run_the_container(arguments, reference)
    return 0


def _run_the_container(arguments: list[str], reference: str) -> int:
    """Runs the stand-in on the host directory mounted at the runtime's run directory, in
    a process of its own, as the daemon runs a container."""
    (volume,) = (entry for entry in arguments if entry.startswith("--volume="))
    mounted = volume.removeprefix("--volume=").rsplit(":", 1)[0]
    julia = arguments[arguments.index(reference) + 1 :]
    return subprocess.call([sys.executable, __file__, *julia[1:-1], mounted])


def main() -> int:
    state = Path(os.environ[STATE_VARIABLE])
    if sys.argv[1] == "--container-cli":
        return _act_as_container_cli(sys.argv[2:], state)
    run_directory = Path(sys.argv[-1])
    _record_launch(state, run_directory)
    behaviour = (state / "behaviour").read_text(encoding="utf-8")
    return _BEHAVIOURS[behaviour](run_directory, state)


if __name__ == "__main__":
    sys.exit(main())
