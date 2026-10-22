"""Run inside a built image by tests/test_container_image.py: prints one JSON line about what
the image holds, or about one cold start of the Sienna runtime.

    python sienna_image_probe.py packages
    python sienna_image_probe.py runtime
    python sienna_image_probe.py cold-start <c_sys5.json> <run directory>
"""

from __future__ import annotations

import importlib.util
import json
import os
import shutil
import subprocess
import sys
import time
from pathlib import Path
from typing import Any, cast

_SIENNA_PACKAGES = (
    "tz_ps_sienna",
    "tz_ps_reader_sienna",
    "tz_ps_writer_sienna",
    "tz_ps_sienna_hdf5",
    "tz_ps_solver_sienna",
)
_HEAP_SIZE_HINT_BYTES = 1_073_741_824


def _report_packages() -> dict[str, object]:
    return {
        "sienna_packages": [name for name in _SIENNA_PACKAGES if importlib.util.find_spec(name)],
        "julia_on_path": shutil.which("julia"),
        "julia_directories": [
            str(path)
            for path in (Path("/usr/local/julia"), Path.home() / "tz-ps-composer" / "runtimes")
            if path.exists()
        ],
    }


def _build_solver() -> Any:
    # The image holds no tz_ps_testing, and finding the runtime reads no object store.
    from tz_ps_ports import SolverDependencies
    from tz_ps_solver_sienna import SiennaSolver

    return SiennaSolver(SolverDependencies(cast(Any, None)))


def _report_runtime() -> dict[str, object]:
    solver = _build_solver()
    runtime = solver.find_runtime()
    return {
        "is_provisioned": solver.is_provisioned(),
        "julia": None if runtime is None else str(runtime.julia),
        "depot": None if runtime is None or runtime.depot is None else str(runtime.depot),
        "sysimage": None if runtime is None or runtime.sysimage is None else str(runtime.sysimage),
    }


def _build_run_directory(document: Path, directory: Path) -> None:
    directory.mkdir(parents=True, exist_ok=True)
    held = json.loads(document.read_text(encoding="utf-8"))
    shutil.copyfile(document, directory / "system.json")
    shutil.copyfile(document.with_suffix(".h5"), directory / held["time_series_storage_file"])
    (directory / "params.json").write_text(json.dumps({"use_slacks": False}), encoding="utf-8")


def _time_a_cold_start(document: Path, directory: Path) -> dict[str, object]:
    _build_run_directory(document, directory)
    runtime = _build_solver().find_runtime()
    if runtime is None:
        return {"error": "the runtime is not provisioned in this image"}
    command = runtime.build_command(directory, heap_size_hint_bytes=_HEAP_SIZE_HINT_BYTES)
    started = time.monotonic()
    process = subprocess.Popen(
        command,
        env=runtime.build_environment(dict(os.environ)),
        stdout=subprocess.PIPE,
        stderr=subprocess.STDOUT,
        text=True,
    )
    phases: dict[str, float] = {}
    assert process.stdout is not None
    for line in process.stdout:
        if line.startswith("::phase "):
            phases[line.removeprefix("::phase ").strip()] = time.monotonic() - started
    exit_code = process.wait()
    return {"phases": phases, "exit_seconds": time.monotonic() - started, "exit_code": exit_code}


def main(arguments: list[str]) -> None:
    mode = arguments[0]
    if mode == "packages":
        report = _report_packages()
    elif mode == "runtime":
        report = _report_runtime()
    else:
        report = _time_a_cold_start(Path(arguments[1]), Path(arguments[2]))
    print(json.dumps(report))


if __name__ == "__main__":
    main(sys.argv[1:])
