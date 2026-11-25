from __future__ import annotations

from tz_ps_ports import Provisioner, ProvisioningError
from tz_ps_runner import UnknownSolverError

from tz_ps_composer.dependencies import build_solver
from tz_ps_composer.errors import NoRuntimeToProvisionError, ProvisioningFailedError


def provision_solver_runtime(framework: str) -> None:
    try:
        solver = build_solver(framework)
    except UnknownSolverError:
        raise NoRuntimeToProvisionError(
            f"no solver for the {framework!r} framework is installed"
        ) from None
    if not isinstance(solver, Provisioner):
        raise NoRuntimeToProvisionError(
            f"the {framework!r} solver runs in Composer's own processes and has no runtime "
            "to provision"
        )
    try:
        solver.provision()
    except ProvisioningError as error:
        raise ProvisioningFailedError(str(error)) from error
