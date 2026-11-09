from typing import Final

from tz_ps_models import RunMethod

from tz_ps_pypsa.solve_options import PYPSA_SOLVE_OPTIONS

OPTIMIZE: Final = "optimize"

PYPSA_METHODS: Final = (
    RunMethod(
        name=OPTIMIZE,
        label="Optimize",
        description=(
            "Finds the dispatch, and the capacities marked extendable, that meet demand at "
            "the least total cost, and writes the results onto a new version."
        ),
        options=PYPSA_SOLVE_OPTIONS,
    ),
)
