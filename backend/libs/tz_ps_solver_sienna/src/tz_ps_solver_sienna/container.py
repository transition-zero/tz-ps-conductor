"""The Sienna runtime as a container of the pinned image, which a laptop runs through the
Docker CLI or Podman's.

A container belongs to the container daemon, not to the solve process, so ending the solve
process does not end it. Each one carries labels naming its owner, and
``discard_containers`` ends those the owner left.
"""

from __future__ import annotations

import logging
import os
import re
import sys
from collections.abc import Sequence
from dataclasses import dataclass
from pathlib import Path, PurePosixPath
from typing import Final

from tz_ps_ports import ProvisioningError

from tz_ps_solver_sienna.pins import Pins
from tz_ps_solver_sienna.provisioning import CommandRunner, is_image_present
from tz_ps_solver_sienna.runtime import Runtime

logger = logging.getLogger(__name__)

MOUNT: Final = PurePosixPath("/sienna-run")
IMAGE_PROJECT: Final = PurePosixPath("/app/backend/runtimes/sienna")
"""Where the runtime image holds the project: its precompiled caches are tied to this path."""

PROVISION_COMMAND: Final = "tz-ps-composer provision sienna"

_LABEL: Final = "tz-ps-composer"
_NAME_PREFIX: Final = "tz-ps-sienna"
_NOT_IN_A_NAME: Final = re.compile(r"[^a-zA-Z0-9_.-]")

_NO_CLI: Final = (
    "the Sienna runtime runs as a container: install Docker Desktop or Podman, then run "
    f"`{PROVISION_COMMAND}` to pull the Sienna runtime image"
)
_NO_DAEMON: Final = (
    "the container runtime does not answer: start Docker Desktop, or run `podman machine start`"
)
_NO_IMAGE: Final = f"run `{PROVISION_COMMAND}` to pull the Sienna runtime image"


def find_container_problem(cli: str | None, pins: Pins, runner: CommandRunner) -> str | None:
    """What stops ``cli`` from running the pinned image, as the remedy to show, or None."""
    if cli is None:
        return _NO_CLI
    try:
        runner.read_output([cli, "version"])
    except ProvisioningError:
        return _NO_DAEMON
    if not is_image_present(cli, pins, runner):
        return _NO_IMAGE
    return None


@dataclass(frozen=True)
class ContainerOwner:
    """Who starts a container. The storage root lock lets one Composer use a spill
    directory at a time, so a container with this owner that runs before any solve of this
    process starts was left by an earlier one."""

    host: str
    spill_directory: str

    def build_labels(self, solve_id: str | None) -> list[str]:
        labels = [
            f"{_LABEL}.runtime=sienna",
            f"{_LABEL}.host={self.host}",
            f"{_LABEL}.spill-directory={self.spill_directory}",
        ]
        return labels if solve_id is None else [*labels, f"{_LABEL}.solve-id={solve_id}"]

    def build_filters(self, solve_id: str | None) -> list[str]:
        return [f"--filter=label={label}" for label in self.build_labels(solve_id)]


@dataclass(frozen=True)
class ContainerRuntime:
    cli: str
    pins: Pins
    memory_limit_bytes: int
    owner: ContainerOwner
    runner: CommandRunner

    def build_name(self, solve_id: str, run_directory: Path) -> str:
        """Unique per attempt: the run directory is made for each one."""
        solve = _NOT_IN_A_NAME.sub("-", solve_id)
        return f"{_NAME_PREFIX}-{solve}-{run_directory.name}"

    def build_command(self, run_directory: Path, *, name: str, solve_id: str) -> list[str]:
        """No ``--rm``: the container must outlive its exit for ``is_oom_killed`` to read its
        state. ``--init`` stops Julia running as PID 1, which ignores SIGTERM."""
        julia = Runtime(PurePosixPath("julia"), IMAGE_PROJECT).build_command(
            MOUNT, heap_size_hint_bytes=self.memory_limit_bytes
        )
        return [
            self.cli,
            "run",
            f"--name={name}",
            "--init",
            "--pull=never",
            *(f"--label={label}" for label in self.owner.build_labels(solve_id)),
            f"--memory={self.memory_limit_bytes}",
            f"--memory-swap={self.memory_limit_bytes}",
            *self.build_user_mapping(),
            f"--volume={run_directory}:{MOUNT}",
            f"--workdir={MOUNT}",
            self.pins.reference,
            *julia,
        ]

    def is_oom_killed(self, name: str) -> bool:
        return is_oom_killed(self.cli, name, self.runner)

    def discard(self, name: str) -> None:
        try:
            self.runner.read_output([self.cli, "rm", "--force", name])
        except ProvisioningError:
            logger.warning("could not remove the Sienna runtime container %s", name, exc_info=True)

    def build_user_mapping(self) -> list[str]:
        """The run directory is the host user's alone (0700), so the runtime must run as that
        user. Rootless Podman maps its root to the host user, so it keeps the id instead."""
        if sys.platform == "win32":
            return []
        if Path(self.cli).stem == "podman":
            return ["--userns=keep-id"]
        return [f"--user={os.getuid()}:{os.getgid()}"]


def is_oom_killed(cli: str, name: str, runner: CommandRunner) -> bool:
    try:
        state = runner.read_output([cli, "inspect", "--format={{json .State.OOMKilled}}", name])
    except ProvisioningError:
        return False
    return state.strip() == "true"


def discard_containers(
    cli: str, filters: Sequence[str], grace_seconds: float, runner: CommandRunner
) -> None:
    try:
        found = runner.read_output([cli, "ps", "--all", "--quiet", *filters]).split()
        if not found:
            return
        runner.read_output([cli, "stop", f"--time={round(grace_seconds)}", *found])
        runner.read_output([cli, "rm", "--force", *found])
    except ProvisioningError:
        logger.warning("could not end the Sienna runtime containers left running", exc_info=True)
