from __future__ import annotations

from collections.abc import Mapping
from dataclasses import dataclass, field
from typing import Any, Final

from tz_ps_models import FailureReason
from tz_ps_ports import SolveError

# A closed set: an unknown key fails the run rather than being ignored, so a
# misspelt option cannot silently solve with the default.
ACCEPTED_PARAMETERS: Final = (
    "backend",
    "solver",
    "solver_io",
    "solver_options",
    "zero_threshold",
    "shadow_prices",
    "postprocessing_active",
)

_BACKEND: Final = "backend"

_SOLVER_OPTIONS: Final = "solver_options"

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

DEFAULT_BACKEND: Final = "highs"


@dataclass(frozen=True)
class RunParameters:
    backend: str = DEFAULT_BACKEND
    solve: dict[str, Any] = field(default_factory=dict)
    """Passed to ``Model.solve`` as keyword arguments; Calliope checks each value."""


def validate_run_parameters(params: Mapping[str, object]) -> RunParameters:
    unknown = sorted(key for key in params if key not in ACCEPTED_PARAMETERS)
    if unknown:
        named = ", ".join(repr(key) for key in unknown)
        accepted = ", ".join(ACCEPTED_PARAMETERS)
        raise SolveError(
            FailureReason.SOLVER_ERROR,
            detail=f"unknown run parameter {named}; accepted: {accepted}",
        )
    _validate_solver_options(params.get(_SOLVER_OPTIONS, {}))
    return RunParameters(
        backend=str(params.get(_BACKEND, DEFAULT_BACKEND)),
        solve={key: value for key, value in params.items() if key != _BACKEND},
    )


def _validate_solver_options(options: object) -> None:
    if not isinstance(options, Mapping):
        raise SolveError(
            FailureReason.SOLVER_ERROR,
            detail=f"run parameter {_SOLVER_OPTIONS!r} must map option names to values",
        )
    refused = sorted(str(name) for name in options if name not in ACCEPTED_SOLVER_OPTIONS)
    if refused:
        named = ", ".join(repr(name) for name in refused)
        accepted = ", ".join(ACCEPTED_SOLVER_OPTIONS)
        raise SolveError(
            FailureReason.SOLVER_ERROR,
            detail=f"solver option {named} is not allowed; accepted: {accepted}",
        )
