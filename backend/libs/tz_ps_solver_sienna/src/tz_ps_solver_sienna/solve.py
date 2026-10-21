"""One solve. The ``tz_ps_composer.solve_runtimes`` entry point names this module, so a
solve process imports it, and every library a solve needs, before its memory limit applies.
"""

from __future__ import annotations

from tz_ps_models import FailureReason
from tz_ps_ports import SolveError, SolverDependencies, SolveRequest


def solve_handover(request: SolveRequest, dependencies: SolverDependencies) -> None:
    # The launcher that writes the run directory, starts the runtime and reads its results
    # replaces this refusal.
    raise SolveError(
        FailureReason.SOLVER_ERROR,
        detail="this Composer cannot solve a Sienna network yet: the Sienna launcher is not built",
    )
