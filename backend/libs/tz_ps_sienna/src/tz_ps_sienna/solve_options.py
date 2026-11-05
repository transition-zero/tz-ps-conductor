from __future__ import annotations

from typing import Final

from tz_ps_models import SolveOption, SolveOptions, SolveOptionType

TIME_LIMIT: Final = "time_limit"
USE_SLACKS: Final = "use_slacks"
SOLVER: Final = "solver"
SOLVER_OPTIONS: Final = "solver_options"
HIGHS: Final = "highs"

# The runtime passes each of these to HiGHS unchecked, so an addition must only tune the
# solve: none names a file, the log, the clock or the process. time_limit is a solve option
# of its own, because the launcher allows for it.
HIGHS_SOLVER_OPTIONS: Final = (
    "presolve",
    "parallel",
    "simplex_strategy",
    "simplex_scale_strategy",
    "primal_feasibility_tolerance",
    "dual_feasibility_tolerance",
    "ipm_optimality_tolerance",
    "mip_feasibility_tolerance",
    "mip_abs_gap",
    "random_seed",
)

SIENNA_SOLVE_OPTIONS: Final = SolveOptions(
    options=(
        SolveOption(
            name=TIME_LIMIT,
            value_type=SolveOptionType.NUMBER,
            minimum=0,
            description="Seconds HiGHS may spend solving before the run fails as timed out. "
            "Left out, the deployment's maximum solve time applies, if it sets one.",
        ),
        SolveOption(
            name=USE_SLACKS,
            value_type=SolveOptionType.BOOLEAN,
            default=False,
            description="Whether the balance slacks at each reference bus may meet demand or "
            "take supply that the generation cannot, at a high cost, so the run reports "
            "unserved and excess power instead of failing as infeasible.",
        ),
        SolveOption(
            name=SOLVER,
            value_type=SolveOptionType.STRING,
            default=HIGHS,
            description="The solver. Only HiGHS is accepted.",
            allowed_values=(HIGHS,),
        ),
        SolveOption(
            name=SOLVER_OPTIONS,
            value_type=SolveOptionType.MAPPING,
            description="Further HiGHS options, under HiGHS's own names, passed on as given. "
            "Only the options listed in allowed_keys are accepted.",
            allowed_keys=HIGHS_SOLVER_OPTIONS,
        ),
    )
)
