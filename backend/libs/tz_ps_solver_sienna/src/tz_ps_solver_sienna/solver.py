from __future__ import annotations

import os
import socket
import threading
import time
from typing import Final

from tz_ps_ports import NetworkHandover, Solver, SolverDependencies, SolveRequest
from tz_ps_sienna import FRAMEWORK_NAME

from tz_ps_solver_sienna.config import SiennaConfig
from tz_ps_solver_sienna.container import (
    PROVISION_COMMAND,
    ContainerOwner,
    ContainerRuntime,
    discard_containers,
    find_container_problem,
)
from tz_ps_solver_sienna.pins import read_pins
from tz_ps_solver_sienna.provisioning import (
    Provisioning,
    SubprocessRunner,
    find_container_cli,
    provision_runtime,
)
from tz_ps_solver_sienna.runtime import PROJECT, Runtime, find_runtime

_CHECK_SECONDS: Final = 10.0
"""How long an answer about the container runtime is kept. Each check starts the container
CLI, which can take a second when its daemon is slow, and the capabilities read it often."""

_CLI_TIMEOUT_SECONDS: Final = 60.0
"""How long a container CLI command other than a pull may take before it counts as failed."""


class SiennaSolver(Solver):
    framework = FRAMEWORK_NAME

    def __init__(self, dependencies: SolverDependencies) -> None:
        self._dependencies = dependencies
        self._config = SiennaConfig.model_validate(dependencies.config)
        self._runner = SubprocessRunner(timeout_seconds=_CLI_TIMEOUT_SECONDS)
        self._checked: tuple[float, str | None] | None = None
        self._checked_lock = threading.Lock()

    def is_provisioned(self) -> bool:
        """True when the runtime runs here as a subprocess, as in the Sienna image, or when a
        container CLI answers and holds the pinned runtime image."""
        return self._find_problem() is None

    def find_provisioning_remedy(self) -> str:
        return self._find_problem() or f"run `{PROVISION_COMMAND}` to pull the Sienna runtime image"

    def provision(self) -> None:
        provision_runtime(
            Provisioning(
                pins=read_pins(),
                path=os.environ.get("PATH", ""),
                runner=SubprocessRunner(),
                configured_cli=self._config.container_cli,
            )
        )

    def find_runtime(self) -> Runtime | None:
        return find_runtime(
            PROJECT,
            path=os.environ.get("PATH", ""),
            depot_path=os.environ.get("JULIA_DEPOT_PATH"),
        )

    def find_container_runtime(self) -> ContainerRuntime | None:
        cli = self._find_cli()
        pins = read_pins()
        if cli is None or find_container_problem(cli, pins, self._runner) is not None:
            return None
        return ContainerRuntime(
            cli, pins, self._config.runtime_memory_limit_bytes, self._build_owner(), self._runner
        )

    def solve(self, request: SolveRequest) -> NetworkHandover:
        # Imported here so that discovering the entry point imports nothing the solve needs.
        from tz_ps_solver_sienna.solve import solve_handover

        runtime = self.find_runtime() or self.find_container_runtime()
        solve_handover(request, self._dependencies, runtime, self.find_provisioning_remedy())
        return request.output_handover

    def discard_solve_runtimes(self, solve_id: str) -> None:
        self._discard(solve_id)

    def discard_left_runtimes(self) -> None:
        self._discard(None)

    def _discard(self, solve_id: str | None) -> None:
        cli = self._find_cli()
        if cli is None:
            return
        grace = self._dependencies.runtime_allowances.grace_seconds
        discard_containers(cli, self._build_owner().build_filters(solve_id), grace, self._runner)

    def _find_problem(self) -> str | None:
        with self._checked_lock:
            now = time.monotonic()
            if self._checked is None or now - self._checked[0] >= _CHECK_SECONDS:
                self._checked = (now, self._find_problem_now())
            return self._checked[1]

    def _find_problem_now(self) -> str | None:
        if self.find_runtime() is not None:
            return None
        return find_container_problem(self._find_cli(), read_pins(), self._runner)

    def _find_cli(self) -> str | None:
        return find_container_cli(os.environ.get("PATH", ""), self._config.container_cli)

    def _build_owner(self) -> ContainerOwner:
        limits = self._dependencies.limits
        spill = "" if limits is None else str(limits.spill_directory)
        return ContainerOwner(host=socket.gethostname(), spill_directory=spill)
