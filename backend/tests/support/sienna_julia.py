"""Reading Sienna documents with PowerSystems.jl, through the Julia project in tests/julia.

TZ_PS_SIENNA_JULIA names the julia executable. Julia finds its packages through its own
JULIA_DEPOT_PATH, where the project must already be instantiated.
"""

from __future__ import annotations

import os
import subprocess
from pathlib import Path
from typing import Final

import pytest

JULIA_VARIABLE: Final = "TZ_PS_SIENNA_JULIA"
PROJECT: Final = Path(__file__).resolve().parents[1] / "julia"
SKIP_REASON: Final = (
    f"{JULIA_VARIABLE} names no Julia with PowerSystems.jl; the sienna-julia CI job runs this"
)
_TIMEOUT_SECONDS: Final = 1800.0


def find_julia() -> str:
    """The julia executable, or a skip that names the CI job that runs the test."""
    held = os.environ.get(JULIA_VARIABLE)
    if not held:
        pytest.skip(SKIP_REASON)
    return held


def run_script(script: str, *arguments: Path) -> list[str]:
    completed = subprocess.run(
        [
            find_julia(),
            "--startup-file=no",
            f"--project={PROJECT}",
            str(PROJECT / script),
            *map(str, arguments),
        ],
        capture_output=True,
        text=True,
        timeout=_TIMEOUT_SECONDS,
        check=False,
    )
    lines = completed.stdout.splitlines()
    assert completed.returncode == 0 and lines[-1:] == ["DONE"], completed.stderr[-4000:]
    return lines


def compare_systems(original: Path, written: Path) -> list[str]:
    """Each difference PowerSystems.jl finds between the two documents, once it has read
    both."""
    return [
        line.removeprefix("DIFFERENCE ")
        for line in run_script("compare_systems.jl", original, written)
        if line.startswith("DIFFERENCE ")
    ]
