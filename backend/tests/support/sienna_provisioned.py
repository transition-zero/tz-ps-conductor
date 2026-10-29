"""The Sienna runtime provisioned on this machine, and the direct solve that checks it.

``PROVISIONED_HOME``, ``PATH`` and ``JULIA_DEPOT_PATH`` are read when the module is imported,
before the autouse isolated_home fixture points HOME at an empty directory, which would hide
Julia's default depot under the real home.
"""

from __future__ import annotations

import json
import os
import subprocess
import sys
import tempfile
from collections.abc import Iterator
from contextlib import contextmanager
from pathlib import Path
from typing import Any, Final, NoReturn

import pytest
from tz_ps_solver_sienna.runtime import PROJECT as RUNTIME_PROJECT
from tz_ps_solver_sienna.runtime import Runtime, find_runtime

PROVISIONED_HOME: Final = Path.home()
_PROVISIONED_PATH: Final = os.environ.get("PATH", "")
_PROVISIONED_DEPOT_PATH: Final = os.environ.get("JULIA_DEPOT_PATH")
NOT_PROVISIONED: Final = (
    "the Sienna runtime is not provisioned on this machine; run `tz-ps-composer provision "
    "sienna`, as the sienna-runtime workflow does"
)
# Set by the sienna-runtime workflow, which provisions the runtime first, so a missing one
# there is a broken provision. Every other CI job runs these tests with no runtime.
RUNTIME_REQUIRED_VARIABLE: Final = "TZ_PS_SIENNA_RUNTIME_REQUIRED"
_LOCK: Final = Path(tempfile.gettempdir()) / "tz-ps-composer-sienna-runtime.lock"
_DIRECT_SOLVE: Final = Path(__file__).resolve().parent / "sienna_direct_solve.jl"
_DIRECT_TIMEOUT_SECONDS: Final = 900.0


@contextmanager
def hold_the_runtime() -> Iterator[None]:
    """One runtime runs at a time across the test workers, because each holds a Julia process
    of about 1.5 GB."""
    if sys.platform == "win32":
        yield
        return
    import fcntl

    with _LOCK.open("w") as held:
        fcntl.flock(held, fcntl.LOCK_EX)
        try:
            yield
        finally:
            fcntl.flock(held, fcntl.LOCK_UN)


def find_provisioned_runtime() -> Runtime | None:
    return find_runtime(
        RUNTIME_PROJECT,
        path=_PROVISIONED_PATH,
        depot_path=_PROVISIONED_DEPOT_PATH,
        user_home=PROVISIONED_HOME,
    )


def build_runtime_environment() -> dict[str, str]:
    """``PATH`` and ``JULIA_DEPOT_PATH`` as ``find_provisioned_runtime`` searched them, with
    each depot named outright, so a runtime started under another home still finds the
    packages in the default depot of the real one."""
    named = [entry for entry in (_PROVISIONED_DEPOT_PATH or "").split(os.pathsep) if entry]
    depots = os.pathsep.join([*named, str(PROVISIONED_HOME / ".julia")])
    return {"PATH": _PROVISIONED_PATH, "JULIA_DEPOT_PATH": depots}


def solve_directly(document: Path, scratch: Path, *, use_slacks: bool) -> dict[str, Any]:
    runtime = find_provisioned_runtime()
    assert runtime is not None, NOT_PROVISIONED
    # Not beside the document, which may be a committed fixture.
    output = scratch / "direct.json"
    completed = subprocess.run(
        [
            str(runtime.julia),
            "--startup-file=no",
            f"--project={RUNTIME_PROJECT}",
            "--compiled-modules=existing",
            "--pkgimages=existing",
            str(_DIRECT_SOLVE),
            str(document),
            "true" if use_slacks else "false",
            str(output),
        ],
        env={**os.environ, "HOME": str(PROVISIONED_HOME), **build_runtime_environment()},
        capture_output=True,
        text=True,
        timeout=_DIRECT_TIMEOUT_SECONDS,
        check=False,
    )
    assert completed.returncode == 0, completed.stderr[-4000:]
    loaded: dict[str, Any] = json.loads(output.read_text(encoding="utf-8"))
    return loaded


def report_no_runtime() -> NoReturn:
    if os.environ.get(RUNTIME_REQUIRED_VARIABLE):
        pytest.fail(NOT_PROVISIONED)
    pytest.skip(NOT_PROVISIONED)
