from typing import Final

from tz_ps_models import (
    SolveOption,
    SolveOptionChoice,
    SolveOptionGroup,
    SolveOptions,
    SolveOptionType,
)

BACKEND: Final = "backend"
DEFAULT_BACKEND: Final = "highs"
SOLVER_OPTIONS: Final = "solver_options"
WINDOW: Final = "window"
HORIZON: Final = "horizon"
FIX_OPTIMAL_CAPACITIES: Final = "fix_optimal_capacities"
ACCEPTED_BACKENDS: Final = (DEFAULT_BACKEND,)
HIGHS_LABEL: Final = "HiGHS"
BACKEND_CHOICES: Final = (SolveOptionChoice(value=DEFAULT_BACKEND, label=HIGHS_LABEL),)
"""The Calliope solver replaces the label and the description with the name of the HiGHS
build the machine installs."""


def build_backend_description(highs_label: str) -> str:
    return (
        f"The backend Calliope builds the optimisation problem on. Only {highs_label} is accepted."
    )


# A closed set: an unknown key fails the run rather than being ignored, so a
# misspelt option cannot silently solve with the default. ``solver`` and ``solver_io``
# are absent because only Calliope's Pyomo backend reads them, where ``solver`` names a
# program to run on the solving host; the HiGHS backend ignores both. ``shadow_prices`` is
# absent because it takes a list of constraint names and a solve option holds only a
# scalar or a mapping, so the run check could not declare it.
ACCEPTED_PARAMETERS: Final = (
    BACKEND,
    SOLVER_OPTIONS,
    "zero_threshold",
    "postprocessing_active",
)

# An allow list, not a deny list: several HiGHS options write files on the solving host
# (log_file, solution_file, write_model_file, write_basis_file and others), and a deny
# list would admit any such option a later HiGHS adds. These cover what a modeller tunes:
# when to stop (time_limit, the MIP gaps), which algorithm runs (solver, presolve,
# run_crossover, simplex_strategy), the tolerances, threads and the random seed. The
# list applies whichever backend is chosen, so another solver's options are refused too.
ACCEPTED_SOLVER_OPTIONS: Final = (
    "time_limit",
    "mip_rel_gap",
    "mip_abs_gap",
    "solver",
    "presolve",
    "run_crossover",
    "simplex_strategy",
    "parallel",
    "threads",
    "random_seed",
    "primal_feasibility_tolerance",
    "dual_feasibility_tolerance",
    "ipm_optimality_tolerance",
    "mip_feasibility_tolerance",
)

_CALLIOPE_GROUP = SolveOptionGroup(slug="calliope", label="Calliope")
_AFTER_SOLVE_GROUP = SolveOptionGroup(slug="after-solve", label="After the solve")

_SHARED_OPTIONS: Final = (
    SolveOption(
        name=BACKEND,
        group=_CALLIOPE_GROUP,
        label="Backend",
        value_type=SolveOptionType.STRING,
        default=DEFAULT_BACKEND,
        description=build_backend_description(HIGHS_LABEL),
        allowed_values=BACKEND_CHOICES,
    ),
    SolveOption(
        name=SOLVER_OPTIONS,
        group=_CALLIOPE_GROUP,
        label="Solver options",
        value_type=SolveOptionType.MAPPING,
        description="Further solver options, under the solver's own names, passed on as "
        "given. Only the options listed in allowed_keys are accepted.",
        allowed_keys=ACCEPTED_SOLVER_OPTIONS,
    ),
    SolveOption(
        name="zero_threshold",
        group=_CALLIOPE_GROUP,
        label="Zero threshold",
        value_type=SolveOptionType.NUMBER,
        minimum=0,
        description="Result values smaller than this are set to zero, as optimisation artefacts.",
    ),
    SolveOption(
        name="postprocessing_active",
        group=_CALLIOPE_GROUP,
        label="Postprocessing",
        value_type=SolveOptionType.BOOLEAN,
        description="Whether Calliope runs its postprocessing after the solve.",
    ),
)

CALLIOPE_SOLVE_OPTIONS: Final = SolveOptions(
    options=(
        *_SHARED_OPTIONS,
        SolveOption(
            name=FIX_OPTIMAL_CAPACITIES,
            group=_AFTER_SOLVE_GROUP,
            label="Fix optimal capacities",
            value_type=SolveOptionType.BOOLEAN,
            default=False,
            description="Whether each capacity takes the optimum the plan found as both its "
            "minimum and its maximum, on the version that holds the results, ready to operate "
            "once no storage is cyclic.",
            writes_inputs=True,
        ),
    )
)

OPERATE_SOLVE_OPTIONS: Final = SolveOptions(
    options=(
        *_SHARED_OPTIONS,
        SolveOption(
            name=WINDOW,
            group=_CALLIOPE_GROUP,
            label="Window",
            value_type=SolveOptionType.STRING,
            default="24h",
            description="How far each window moves on from the last, as a pandas frequency "
            "such as 24h.",
        ),
        SolveOption(
            name=HORIZON,
            group=_CALLIOPE_GROUP,
            label="Horizon",
            value_type=SolveOptionType.STRING,
            default="48h",
            description="How far ahead each window looks, as a pandas frequency such as 48h. "
            "At least the window.",
        ),
    )
)
