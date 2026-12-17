from collections.abc import Iterable, Mapping
from dataclasses import dataclass

from tz_ps_models import (
    SolveOption,
    SolveOptionChoice,
    SolveOptionCondition,
    SolveOptionGroup,
    SolveOptions,
    SolveOptionType,
)

HIGHS = "highs"
HIGHS_LABEL = "HiGHS"
"""The PyPSA solver replaces this with the name of the HiGHS build the machine installs."""

SOLVER_LABELS: Mapping[str, str] = {"gurobi": "Gurobi", "cplex": "CPLEX"}
"""A client shows a solver this mapping leaves out under its own value."""

SOLVER = "solver"
ALGORITHM = "algorithm"
THREADS = "threads"
CROSSOVER = "crossover"
TIME_LIMIT = "time_limit"
MIP_GAP = "mip_gap"
SOLVER_OPTIONS = "solver_options"
PASS_NAMES_TO_SOLVER = "pass_names_to_solver"
LIMITS_AS_BOUNDS = "limits_as_bounds"
SPARSE_KIRCHHOFF = "sparse_kirchhoff"
INCLUDE_OBJECTIVE_CONSTANT = "include_objective_constant"
ASSIGN_ALL_DUALS = "assign_all_duals"
FIX_OPTIMAL_CAPACITIES = "fix_optimal_capacities"
FIX_OPTIMAL_DISPATCH = "fix_optimal_dispatch"

PYPSA_KEYWORD_OPTIONS = (
    INCLUDE_OBJECTIVE_CONSTANT,
    "linearized_unit_commitment",
    "transmission_losses",
    "compute_infeasibilities",
)
"""Passed to ``Network.optimize`` under their own names."""

HIGHS_SOLVER_OPTIONS = (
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
    "qp_regularization_value",
)
"""The HiGHS options a run may set by name. Each only tunes the solve: none names a file,
the log, the clock or the process, and none repeats an option declared below. A raw option
reaches HiGHS unchecked, so an addition must meet the same bar."""

HIPO = "hipo"


@dataclass(frozen=True)
class HighsAlgorithm:
    label: str
    listed_as: str
    """How ``build_algorithm_description`` names the algorithm inside a sentence."""


HIGHS_ALGORITHMS: Mapping[str, HighsAlgorithm] = {
    "simplex": HighsAlgorithm("Simplex", "simplex"),
    "ipm": HighsAlgorithm(
        "Interior point (ipm)", "interior point, HiPO where it is installed (ipm)"
    ),
    "ipx": HighsAlgorithm("IPX interior point (ipx)", "the IPX interior point (ipx)"),
    HIPO: HighsAlgorithm("HiPO interior point (hipo)", "the HiPO interior point (hipo)"),
    "pdlp": HighsAlgorithm("First-order PDLP (pdlp)", "first-order PDLP (pdlp)"),
}


def build_algorithm_choices(offered: Iterable[str]) -> tuple[SolveOptionChoice, ...]:
    return tuple(
        SolveOptionChoice(value=algorithm, label=HIGHS_ALGORITHMS[algorithm].label)
        for algorithm in offered
    )


def build_solver_description(highs_label: str) -> str:
    return (
        f"{highs_label} comes with Conductor. Another solver is offered only when it is "
        "installed and licensed."
    )


def build_algorithm_description(offered: Iterable[str]) -> str:
    algorithms = tuple(offered)
    named = [HIGHS_ALGORITHMS[algorithm].listed_as for algorithm in algorithms]
    listed = " or ".join([", ".join(named[:-1]), named[-1]] if len(named) > 1 else named)
    ending = (
        "The default is the HiPO interior point (hipo), except with a quadratic cost, where "
        "HiGHS chooses."
        if HIPO in algorithms
        else "Left unchosen, HiGHS chooses."
    )
    return f"The HiGHS algorithm: {listed}. {ending}"


_WITH_HIGHS = (SolveOptionCondition(option=SOLVER, values=(HIGHS,)),)

HIGHS_GROUP_SLUG = "highs"
_HIGHS_GROUP = SolveOptionGroup(slug=HIGHS_GROUP_SLUG, label=HIGHS_LABEL)
_PYPSA_GROUP = SolveOptionGroup(slug="pypsa", label="PyPSA")
_AFTER_SOLVE_GROUP = SolveOptionGroup(slug="after-solve", label="After the solve")


def _build_highs_option(
    name: str, label: str, value_type: SolveOptionType, description: str, **declared: object
) -> SolveOption:
    return SolveOption.model_validate(
        {
            "name": name,
            "label": label,
            "value_type": value_type,
            "description": description,
            "applies_when": _WITH_HIGHS,
            "group": _HIGHS_GROUP,
            **declared,
        }
    )


def _build_flag(name: str, label: str, description: str, *, default: bool = False) -> SolveOption:
    return SolveOption(
        name=name,
        label=label,
        value_type=SolveOptionType.BOOLEAN,
        default=default,
        description=description,
        group=_PYPSA_GROUP,
    )


def _build_fix(name: str, label: str, description: str) -> SolveOption:
    return SolveOption(
        name=name,
        label=label,
        value_type=SolveOptionType.BOOLEAN,
        default=False,
        description=description,
        group=_AFTER_SOLVE_GROUP,
        writes_inputs=True,
    )


# The solver list is left open, and the algorithms are the most HiGHS can offer: what the
# machine can solve with is a fact about it, so the PyPSA solver narrows both when it is
# created.
PYPSA_SOLVE_OPTIONS = SolveOptions(
    options=(
        SolveOption(
            name=SOLVER,
            group=_PYPSA_GROUP,
            label="Solver",
            value_type=SolveOptionType.STRING,
            default=HIGHS,
            description=build_solver_description(HIGHS_LABEL),
        ),
        _build_highs_option(
            ALGORITHM,
            "Algorithm",
            SolveOptionType.STRING,
            build_algorithm_description(HIGHS_ALGORITHMS),
            allowed_values=build_algorithm_choices(HIGHS_ALGORITHMS),
        ),
        _build_highs_option(
            THREADS,
            "Threads",
            SolveOptionType.INTEGER,
            "How many threads HiGHS may use. Left unchosen, HiGHS chooses.",
            minimum=1,
        ),
        _build_highs_option(
            CROSSOVER,
            "Crossover",
            SolveOptionType.BOOLEAN,
            "Whether HiGHS runs crossover after an interior point solve, to reach a basic "
            "solution. Left unchosen, HiGHS chooses.",
        ),
        _build_highs_option(
            TIME_LIMIT,
            "Time limit",
            SolveOptionType.NUMBER,
            "The most seconds HiGHS may run before it stops.",
            minimum=0,
        ),
        _build_highs_option(
            MIP_GAP,
            "MIP gap",
            SolveOptionType.NUMBER,
            "The relative MIP gap at which HiGHS stops (mip_rel_gap).",
            minimum=0,
        ),
        _build_highs_option(
            SOLVER_OPTIONS,
            "Solver options",
            SolveOptionType.MAPPING,
            "Further HiGHS options, under HiGHS's own names, passed on as given. Only "
            "the options listed in allowed_keys are accepted.",
            allowed_keys=HIGHS_SOLVER_OPTIONS,
        ),
        _build_highs_option(
            PASS_NAMES_TO_SOLVER,
            "Pass names to solver",
            SolveOptionType.BOOLEAN,
            "Whether HiGHS is given the name of every row and column, so that its log and "
            "messages show names, not indices. Names cost memory.",
            default=False,
        ),
        _build_highs_option(
            LIMITS_AS_BOUNDS,
            "Limits as bounds",
            SolveOptionType.BOOLEAN,
            "Whether the dispatch limits of fixed-capacity components reach HiGHS as "
            "variable bounds, not as constraint rows, which takes much less memory. The "
            "objective is the same, but where several solutions cost the same the dispatch "
            "and prices may differ, as with another HiGHS version. The duals of those "
            "limits are lost, so assign_all_duals leaves out their mu_lower and mu_upper. A "
            "model with a quadratic cost is left unchanged.",
            default=False,
        ),
        _build_highs_option(
            SPARSE_KIRCHHOFF,
            "Sparse Kirchhoff",
            SolveOptionType.BOOLEAN,
            "Whether each Kirchhoff voltage law row is built from the branches of its own "
            "cycle only. The rows are the same, and a meshed AC network takes much less "
            "memory to build. A model with investment periods or an optimised phase shift "
            "is built as before.",
            default=True,
        ),
        _build_flag(
            INCLUDE_OBJECTIVE_CONSTANT,
            "Keep the objective constant out of the solver's objective",
            "Whether the metadata keeps the capital cost of the capacity an extendable "
            "component already holds apart from the objective, as the objective constant. "
            "With the option off, the metadata holds that cost inside the objective, and "
            "an objective constant of 0. The objective a run reports includes that cost "
            "either way. With the option on, the objective the solver works on leaves the "
            "cost out, and so do the solver's own log lines. A model with more than one "
            "best answer can give different component values under the two settings. The "
            "solver's gap applies to the objective it works on, so a model with integer "
            "variables can accept an answer with a different total.",
            # PyPSA's own current default, as #3255 decided: True for PyPSA 1.4. It moves to
            # False with the pin to PyPSA 2.0.
            default=True,
        ),
        _build_flag(
            "linearized_unit_commitment",
            "Linearised unit commitment",
            "Whether unit commitment is relaxed to a linear problem.",
        ),
        SolveOption(
            name="transmission_losses",
            group=_PYPSA_GROUP,
            label="Transmission losses",
            value_type=SolveOptionType.INTEGER,
            default=0,
            minimum=0,
            description=(
                "How many tangents approximate the losses of each passive branch; 0 "
                "models no losses."
            ),
        ),
        _build_flag(
            ASSIGN_ALL_DUALS,
            "Assign all duals",
            "Whether every constraint's dual is kept. A linear model fills the mu_lower and "
            "mu_upper of its components; limits_as_bounds and a model with integer "
            "variables leave them empty.",
            default=True,
        ),
        _build_flag(
            "compute_infeasibilities",
            "Compute infeasibilities",
            "Whether an infeasible model's irreducible infeasible set is computed, for a "
            "solver that can.",
        ),
        _build_fix(
            FIX_OPTIMAL_CAPACITIES,
            "Fix optimal capacities",
            "Whether each extendable capacity takes the optimum the solve found and stops "
            "being extendable, on the version that holds the results.",
        ),
        _build_fix(
            FIX_OPTIMAL_DISPATCH,
            "Fix optimal dispatch",
            "Whether each set-point takes the dispatch the solve found, on the version that "
            "holds the results, ready for a power flow.",
        ),
    )
)


X_TOL = "x_tol"
USE_SEED = "use_seed"
DISTRIBUTE_SLACK = "distribute_slack"
SLACK_WEIGHTS = "slack_weights"

PF_SLACK_WEIGHTS = (
    SolveOptionChoice(value="p_set", label="Set point (p_set)"),
    SolveOptionChoice(value="p_nom", label="Capacity (p_nom)"),
)
"""PyPSA also takes ``p_nom_opt``, which a version a power flow solves need not hold, and
refuses weights that are all zero."""

PF_SOLVE_OPTIONS = SolveOptions(
    options=(
        SolveOption(
            name=X_TOL,
            group=_PYPSA_GROUP,
            label="Tolerance",
            value_type=SolveOptionType.NUMBER,
            default=1e-6,
            minimum=0,
            description=(
                "The largest power mismatch, in per unit, at which a timestep counts as converged."
            ),
        ),
        _build_flag(
            USE_SEED,
            "Use seed",
            "Whether each timestep starts from the voltages the version holds, such as an "
            "earlier power flow's, rather than from 1 per unit and 0 degrees.",
        ),
        _build_flag(
            DISTRIBUTE_SLACK,
            "Distribute slack",
            "Whether the slack is shared among the generators, rather than taken by the "
            "slack generator alone.",
        ),
        SolveOption(
            name=SLACK_WEIGHTS,
            group=_PYPSA_GROUP,
            label="Slack weights",
            value_type=SolveOptionType.STRING,
            default="p_set",
            allowed_values=PF_SLACK_WEIGHTS,
            description=(
                "How the slack is shared: in proportion to each generator's set-point "
                "(p_set) or its capacity (p_nom)."
            ),
            applies_when=(SolveOptionCondition(option=DISTRIBUTE_SLACK, values=(True,)),),
        ),
    )
)
