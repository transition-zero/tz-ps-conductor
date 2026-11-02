"""``tz-ps-composer provision sienna``: pull the pinned runtime image through the machine's
container CLI, and check that what arrived is the pinned digest."""

from __future__ import annotations

import json
import shutil
import subprocess
from collections.abc import Sequence
from dataclasses import dataclass
from pathlib import Path
from typing import Final, Protocol

from tz_ps_ports import ProvisioningError

from tz_ps_solver_sienna.pins import Pins

CONTAINER_CLIS: Final = ("docker", "podman")
"""Searched in this order, unless ``sienna.container_cli`` names one. Podman takes the same
arguments for every command Composer runs but the user mapping."""

_NO_CONTAINER_CLI: Final = (
    "no container CLI was found on PATH: the Sienna runtime runs as a container, so install "
    "Docker Desktop or Podman"
)


class CommandRunner(Protocol):
    def run(self, command: Sequence[str]) -> None:
        """Run ``command`` to its end, and raise ``ProvisioningError`` when it fails."""
        ...

    def read_output(self, command: Sequence[str]) -> str:
        """Run ``command`` to its end and answer its standard output, and raise
        ``ProvisioningError`` when it fails."""
        ...


class SubprocessRunner:
    """``run`` leaves the output on this process's console, so the engineer sees the pull's
    progress. A command still running after ``timeout_seconds`` is killed, and fails."""

    def __init__(self, timeout_seconds: float | None = None) -> None:
        self._timeout_seconds = timeout_seconds

    def run(self, command: Sequence[str]) -> None:
        self._run(command, capture=False)

    def read_output(self, command: Sequence[str]) -> str:
        return self._run(command, capture=True)

    def _run(self, command: Sequence[str], *, capture: bool) -> str:
        try:
            completed = subprocess.run(
                list(command),
                check=False,
                capture_output=capture,
                text=True,
                timeout=self._timeout_seconds,
            )
        except subprocess.TimeoutExpired as error:
            raise ProvisioningError(
                f"{' '.join(command)} did not finish in {self._timeout_seconds:g} s"
            ) from error
        except OSError as error:
            raise ProvisioningError(f"could not run {' '.join(command)}: {error}") from error
        if completed.returncode != 0:
            raise ProvisioningError(f"{' '.join(command)} exited with code {completed.returncode}")
        return completed.stdout or ""


def find_container_cli(path: str, configured: str | None = None) -> str | None:
    for name in (configured,) if configured else CONTAINER_CLIS:
        found = shutil.which(name, path=path) if path else None
        if found is not None:
            return found
    return None


@dataclass(frozen=True)
class Provisioning:
    pins: Pins
    path: str
    """The ``PATH`` to search for a container CLI."""
    runner: CommandRunner
    configured_cli: str | None = None


def provision_runtime(provisioning: Provisioning) -> None:
    cli = find_container_cli(provisioning.path, provisioning.configured_cli)
    if cli is None:
        raise ProvisioningError(_NO_CONTAINER_CLI)
    pins = provisioning.pins
    try:
        provisioning.runner.run([cli, "pull", pins.reference])
    except ProvisioningError as error:
        # The pull's own output, on the console, says why; a refusal is the usual cause
        # while the image is private (design decision 39).
        raise ProvisioningError(
            f"{error}. If the registry refused the pull, log in with "
            f"`{Path(cli).stem} login ghcr.io` and a GitHub token with the read:packages "
            "scope, then provision again"
        ) from error
    found = _read_repo_digests(cli, pins, provisioning.runner)
    # A pull by digest already refuses other content; this also catches a CLI that answered
    # a pull without honouring the digest.
    if pins.reference not in found:
        raise ProvisioningError(
            f"the pulled image {pins.image} has digests {', '.join(found) or 'none'}, not the "
            f"pinned {pins.digest}"
        )


def is_image_present(cli: str, pins: Pins, runner: CommandRunner) -> bool:
    try:
        return pins.reference in _read_repo_digests(cli, pins, runner)
    except ProvisioningError:
        return False


def _read_repo_digests(cli: str, pins: Pins, runner: CommandRunner) -> list[str]:
    output = runner.read_output(
        [cli, "image", "inspect", "--format", "{{json .RepoDigests}}", pins.reference]
    )
    found: list[str] = json.loads(output) or []
    return found
