from typing import Final

from tz_ps_models import HAS_RESULTS, MethodPrecondition, MethodWrites, RunMethod

from tz_ps_calliope.solve_options import (
    CALLIOPE_SOLVE_OPTIONS,
    FIX_OPTIMAL_CAPACITIES,
    OPERATE_SOLVE_OPTIONS,
)

PLAN: Final = "plan"

OPERATE: Final = "operate"

FIXED_CAPACITIES: Final = MethodPrecondition(
    name="fixed_capacities",
    unmet_detail="This version leaves some capacities free. Run Plan with Fix optimal capacities "
    "ticked first.",
)

NO_CYCLIC_STORAGE: Final = MethodPrecondition(
    name="no_cyclic_storage",
    unmet_detail="This version holds cyclic storage. Turn cyclic storage off first.",
)

CALLIOPE_METHODS: Final = (
    RunMethod(
        name=PLAN,
        label="Plan",
        description=(
            "Finds the capacities and the dispatch that meet demand at the least total cost "
            "over the whole horizon at once, and writes the results onto a new version."
        ),
        options=CALLIOPE_SOLVE_OPTIONS,
    ),
    RunMethod(
        name=FIX_OPTIMAL_CAPACITIES,
        label="Fix optimal capacities",
        description=(
            "Each capacity takes the optimum that run found as both its minimum and its "
            "maximum, on a new version with no results, ready to operate."
        ),
        preconditions=(HAS_RESULTS,),
        writes=MethodWrites.INPUTS,
        has_objective=False,
        is_offered=False,
    ),
    RunMethod(
        name=OPERATE,
        label="Operate",
        description=(
            "Finds the dispatch that meets demand at the least operating cost with the "
            "capacities as they are fixed, one rolling window at a time, and writes the "
            "results onto a new version."
        ),
        preconditions=(FIXED_CAPACITIES, NO_CYCLIC_STORAGE),
        options=OPERATE_SOLVE_OPTIONS,
    ),
)
