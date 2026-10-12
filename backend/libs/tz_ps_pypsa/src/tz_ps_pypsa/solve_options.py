from tz_ps_models import SolveOption, SolveOptionCondition, SolveOptions, SolveOptionType

HIGHS = "highs"

SOLVER = "solver"
METHOD = "method"
THREADS = "threads"
CROSSOVER = "crossover"
TIME_LIMIT = "time_limit"
MIP_GAP = "mip_gap"
SOLVER_OPTIONS = "solver_options"
INCLUDE_OBJECTIVE_CONSTANT = "include_objective_constant"

PYPSA_KEYWORD_OPTIONS = (
    INCLUDE_OBJECTIVE_CONSTANT,
    "linearized_unit_commitment",
    "transmission_losses",
    "assign_all_duals",
    "compute_infeasibilities",
)
"""Passed to ``Network.optimize`` under their own names."""

_WITH_HIGHS = (SolveOptionCondition(option=SOLVER, values=(HIGHS,)),)


def _build_highs_option(
    name: str, value_type: SolveOptionType, description: str, **declared: object
) -> SolveOption:
    return SolveOption.model_validate(
        {
            "name": name,
            "value_type": value_type,
            "description": description,
            "applies_when": _WITH_HIGHS,
            **declared,
        }
    )


def _build_flag(name: str, description: str) -> SolveOption:
    return SolveOption(
        name=name, value_type=SolveOptionType.BOOLEAN, default=False, description=description
    )


# The solver list is left open: which solvers are installed is a fact about the machine,
# so the PyPSA solver narrows it when it is created.
PYPSA_SOLVE_OPTIONS = SolveOptions(
    options=(
        SolveOption(
            name=SOLVER,
            value_type=SolveOptionType.STRING,
            default=HIGHS,
            description="The solver linopy hands the model to.",
        ),
        _build_highs_option(
            METHOD,
            SolveOptionType.STRING,
            "The HiGHS method: simplex, interior point (ipm), the HiPO interior point "
            "(hipo) or first-order PDLP (pdlp). Left unchosen, HiGHS chooses.",
            allowed_values=("simplex", "ipm", "hipo", "pdlp"),
        ),
        _build_highs_option(
            THREADS,
            SolveOptionType.INTEGER,
            "How many threads HiGHS may use. Left unchosen, HiGHS chooses.",
            minimum=1,
        ),
        _build_highs_option(
            CROSSOVER,
            SolveOptionType.BOOLEAN,
            "Whether HiGHS runs crossover after an interior point solve, to reach a basic "
            "solution. Left unchosen, HiGHS chooses.",
        ),
        _build_highs_option(
            TIME_LIMIT,
            SolveOptionType.NUMBER,
            "The most seconds HiGHS may run before it stops.",
            minimum=0,
        ),
        _build_highs_option(
            MIP_GAP,
            SolveOptionType.NUMBER,
            "The relative MIP gap at which HiGHS stops (mip_rel_gap).",
            minimum=0,
        ),
        SolveOption(
            name=SOLVER_OPTIONS,
            value_type=SolveOptionType.MAPPING,
            description=(
                "Options passed to the solver as given, under the solver's own names. "
                "An option chosen above wins over the same option here."
            ),
        ),
        _build_flag(
            INCLUDE_OBJECTIVE_CONSTANT,
            "Whether the objective includes the constant term from existing capacity.",
        ),
        _build_flag(
            "linearized_unit_commitment",
            "Whether unit commitment is relaxed to a linear problem.",
        ),
        SolveOption(
            name="transmission_losses",
            value_type=SolveOptionType.INTEGER,
            default=0,
            minimum=0,
            description=(
                "How many tangents approximate the losses of each passive branch; 0 "
                "models no losses."
            ),
        ),
        _build_flag("assign_all_duals", "Whether every constraint's dual is kept."),
        _build_flag(
            "compute_infeasibilities",
            "Whether an infeasible model's irreducible infeasible set is computed, for a "
            "solver that can.",
        ),
    )
)
