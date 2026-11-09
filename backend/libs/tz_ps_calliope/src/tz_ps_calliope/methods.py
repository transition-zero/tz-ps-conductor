from typing import Final

from tz_ps_models import RunMethod

from tz_ps_calliope.solve_options import CALLIOPE_SOLVE_OPTIONS

PLAN: Final = "plan"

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
)
