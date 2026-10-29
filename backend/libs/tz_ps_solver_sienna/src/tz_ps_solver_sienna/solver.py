from __future__ import annotations

import os

from tz_ps_ports import NetworkHandover, Solver, SolverDependencies, SolveRequest
from tz_ps_sienna import FRAMEWORK_NAME

from tz_ps_solver_sienna.pins import read_pins
from tz_ps_solver_sienna.provisioning import (
    Provisioning,
    SubprocessRunner,
    find_container_cli,
    is_image_present,
    provision_runtime,
)
from tz_ps_solver_sienna.runtime import PROJECT, Runtime, find_runtime

PROVISION_COMMAND = "tz-ps-composer provision sienna"


class SiennaSolver(Solver):
    framework = FRAMEWORK_NAME

    def __init__(self, dependencies: SolverDependencies) -> None:
        self._dependencies = dependencies

    def is_provisioned(self) -> bool:
        """True when the runtime runs here, as in the Sienna image, or when the container CLI
        holds the pinned runtime image."""
        if self.find_runtime() is not None:
            return True
        path = os.environ.get("PATH", "")
        cli = find_container_cli(path)
        return cli is not None and is_image_present(cli, read_pins(), SubprocessRunner())

    def find_provisioning_remedy(self) -> str:
        return f"run `{PROVISION_COMMAND}` to pull the Sienna runtime image"

    def provision(self) -> None:
        provision_runtime(
            Provisioning(
                pins=read_pins(),
                path=os.environ.get("PATH", ""),
                runner=SubprocessRunner(),
            )
        )

    def find_runtime(self) -> Runtime | None:
        return find_runtime(
            PROJECT,
            path=os.environ.get("PATH", ""),
            depot_path=os.environ.get("JULIA_DEPOT_PATH"),
        )

    def solve(self, request: SolveRequest) -> NetworkHandover:
        # Imported here so that discovering the entry point imports nothing the solve needs.
        from tz_ps_solver_sienna.solve import solve_handover

        solve_handover(
            request, self._dependencies, self.find_runtime(), self.find_provisioning_remedy()
        )
        return request.output_handover
