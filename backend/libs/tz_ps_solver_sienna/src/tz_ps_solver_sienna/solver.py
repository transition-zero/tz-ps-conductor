from __future__ import annotations

import os
from pathlib import Path

from tz_ps_ports import NetworkHandover, Solver, SolverDependencies, SolveRequest
from tz_ps_sienna import FRAMEWORK_NAME

from tz_ps_solver_sienna.pins import read_pins
from tz_ps_solver_sienna.runtime import PROJECT, Runtime, RuntimeLayout, find_runtime

PROVISION_COMMAND = "tz-ps-composer provision sienna"


class SiennaSolver(Solver):
    framework = FRAMEWORK_NAME

    def __init__(self, dependencies: SolverDependencies) -> None:
        self._dependencies = dependencies

    def is_provisioned(self) -> bool:
        return self.find_runtime() is not None

    def find_provisioning_remedy(self) -> str:
        return (
            f"run `{PROVISION_COMMAND}` to install Julia and the runtime under "
            f"{RuntimeLayout.build_for_user_home(Path('~')).home}"
        )

    def find_runtime(self) -> Runtime | None:
        return find_runtime(
            RuntimeLayout.build_for_user_home(Path.home()),
            PROJECT,
            read_pins().julia_version,
            path=os.environ.get("PATH", ""),
            depot_path=os.environ.get("JULIA_DEPOT_PATH"),
        )

    def solve(self, request: SolveRequest) -> NetworkHandover:
        # Imported here so that discovering the entry point imports nothing the solve needs.
        from tz_ps_solver_sienna.solve import solve_handover

        solve_handover(request, self._dependencies)
        return request.output_handover
