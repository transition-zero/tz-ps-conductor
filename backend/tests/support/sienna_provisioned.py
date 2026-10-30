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
from unittest import mock

import pytest
from tz_ps_ports import SolverDependencies
from tz_ps_solver_sienna import SiennaSolver
from tz_ps_solver_sienna.container import IMAGE_PROJECT, MOUNT, ContainerRuntime
from tz_ps_solver_sienna.runtime import PROJECT as RUNTIME_PROJECT
from tz_ps_solver_sienna.runtime import Runtime, find_runtime
from tz_ps_testing.in_memory_object_store import InMemoryObjectStore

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
_DIRECT_FLAGS: Final = ("--startup-file=no", "--compiled-modules=existing", "--pkgimages=existing")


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


def find_provisioned_container() -> ContainerRuntime | None:
    """The pinned image, through the container CLI on the PATH the tests started with."""
    with mock.patch.dict(os.environ, {"PATH": _PROVISIONED_PATH}):
        return SiennaSolver(SolverDependencies(InMemoryObjectStore())).find_container_runtime()


def is_runtime_provisioned() -> bool:
    return find_provisioned_runtime() is not None or find_provisioned_container() is not None


def build_runtime_environment() -> dict[str, str]:
    """``PATH`` and ``JULIA_DEPOT_PATH`` as ``find_provisioned_runtime`` searched them, with
    each depot named outright, so a runtime started under another home still finds the
    packages in the default depot of the real one."""
    named = [entry for entry in (_PROVISIONED_DEPOT_PATH or "").split(os.pathsep) if entry]
    depots = os.pathsep.join([*named, str(PROVISIONED_HOME / ".julia")])
    return {"PATH": _PROVISIONED_PATH, "JULIA_DEPOT_PATH": depots}


def solve_directly(document: Path, scratch: Path, *, use_slacks: bool) -> dict[str, Any]:
    """Solves in the provisioned julia, or else in a container of the pinned image."""
    # Not beside the document, which may be a committed fixture.
    output = scratch / "direct.json"
    slacks = "true" if use_slacks else "false"
    runtime = find_provisioned_runtime()
    if runtime is not None:
        command = [
            str(runtime.julia),
            *_DIRECT_FLAGS,
            f"--project={RUNTIME_PROJECT}",
            str(_DIRECT_SOLVE),
            str(document),
            slacks,
            str(output),
        ]
    else:
        command = _build_direct_container_command(document, scratch, slacks)
    completed = subprocess.run(
        command,
        env={**os.environ, "HOME": str(PROVISIONED_HOME), **build_runtime_environment()},
        capture_output=True,
        text=True,
        timeout=_DIRECT_TIMEOUT_SECONDS,
        check=False,
    )
    assert completed.returncode == 0, completed.stderr[-4000:]
    loaded: dict[str, Any] = json.loads(output.read_text(encoding="utf-8"))
    return loaded


def _build_direct_container_command(document: Path, scratch: Path, slacks: str) -> list[str]:
    container = find_provisioned_container()
    assert container is not None, NOT_PROVISIONED
    return [
        container.cli,
        "run",
        "--rm",
        "--init",
        "--pull=never",
        *container.build_user_mapping(),
        f"--volume={document.parent}:/sienna-document:ro",
        f"--volume={_DIRECT_SOLVE.parent}:/sienna-support:ro",
        f"--volume={scratch}:{MOUNT}",
        container.pins.reference,
        "julia",
        *_DIRECT_FLAGS,
        f"--project={IMAGE_PROJECT}",
        f"/sienna-support/{_DIRECT_SOLVE.name}",
        f"/sienna-document/{document.name}",
        slacks,
        f"{MOUNT}/direct.json",
    ]


def report_no_runtime() -> NoReturn:
    if os.environ.get(RUNTIME_REQUIRED_VARIABLE):
        pytest.fail(NOT_PROVISIONED)
    pytest.skip(NOT_PROVISIONED)
