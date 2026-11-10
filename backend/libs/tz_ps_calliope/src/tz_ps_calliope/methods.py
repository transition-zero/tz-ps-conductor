from typing import Final

from tz_ps_models import MethodPrecondition, MethodWrites, RunMethod

from tz_ps_calliope.solve_options import CALLIOPE_SOLVE_OPTIONS, OPERATE_SOLVE_OPTIONS

PLAN: Final = "plan"

FIX_OPTIMAL_CAPACITIES: Final = "fix_optimal_capacities"

OPERATE: Final = "operate"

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
        preconditions=(MethodPrecondition.HAS_RESULTS,),
        writes=MethodWrites.INPUTS,
        has_objective=False,
    ),
    RunMethod(
        name=OPERATE,
        label="Operate",
        description=(
            "Finds the dispatch that meets demand at the least operating cost with the "
            "capacities as they are fixed, one rolling window at a time, and writes the "
            "results onto a new version."
        ),
        preconditions=(MethodPrecondition.FIXED_CAPACITIES, MethodPrecondition.NO_CYCLIC_STORAGE),
        options=OPERATE_SOLVE_OPTIONS,
    ),
)
