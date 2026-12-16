from typing import Final

from tz_ps_models import HAS_RESULTS, MethodWrites, RunMethod

from tz_ps_pypsa.solve_options import (
    FIX_OPTIMAL_CAPACITIES,
    FIX_OPTIMAL_DISPATCH,
    PF_SOLVE_OPTIONS,
    PYPSA_SOLVE_OPTIONS,
)
from tz_ps_pypsa.stochastic_scenarios import (
    NO_CONSTRAINTS_WITH_STOCHASTIC_SCENARIOS,
    NO_STOCHASTIC_SCENARIOS,
)

OPTIMIZE: Final = "optimize"

PF: Final = "pf"

PYPSA_METHODS: Final = (
    RunMethod(
        name=OPTIMIZE,
        label="Optimize",
        description=(
            "Finds the dispatch, and the capacities marked extendable, that meet demand at "
            "the least total cost, and writes the results onto a new version."
        ),
        preconditions=(NO_CONSTRAINTS_WITH_STOCHASTIC_SCENARIOS,),
        options=PYPSA_SOLVE_OPTIONS,
    ),
    RunMethod(
        name=PF,
        label="Power flow",
        description=(
            "Finds the voltages and the flows that the set-points give, by a full AC power "
            "flow at each timestep, and writes them onto a new version. A timestep that "
            "does not converge is named in a warning."
        ),
        preconditions=(NO_STOCHASTIC_SCENARIOS,),
        has_objective=False,
        options=PF_SOLVE_OPTIONS,
    ),
    RunMethod(
        name=FIX_OPTIMAL_CAPACITIES,
        label="Fix optimal capacities",
        description=(
            "Each extendable capacity takes the optimum that run found, and stops being "
            "extendable, on a new version with no results."
        ),
        preconditions=(NO_STOCHASTIC_SCENARIOS, HAS_RESULTS),
        writes=MethodWrites.INPUTS,
        has_objective=False,
        is_offered=False,
    ),
    RunMethod(
        name=FIX_OPTIMAL_DISPATCH,
        label="Fix optimal dispatch",
        description=(
            "Each set-point takes the dispatch that run found, on a new version with no "
            "results, ready for a power flow."
        ),
        preconditions=(NO_STOCHASTIC_SCENARIOS, HAS_RESULTS),
        writes=MethodWrites.INPUTS,
        has_objective=False,
        is_offered=False,
    ),
)
