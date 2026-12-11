from __future__ import annotations

from collections.abc import Mapping
from dataclasses import dataclass, field
from typing import Any

import pandas as pd
from tz_ps_calliope.methods import CALLIOPE_METHODS
from tz_ps_calliope.solve_options import (
    ACCEPTED_BACKENDS,
    ACCEPTED_SOLVER_OPTIONS,
    BACKEND,
    DEFAULT_BACKEND,
    FIX_OPTIMAL_CAPACITIES,
    HORIZON,
    OPERATE_SOLVE_OPTIONS,
    SOLVER_OPTIONS,
    WINDOW,
)
from tz_ps_models import FailureReason
from tz_ps_ports import SolveError

_BUILD_OPERATE: frozenset[str] = frozenset({WINDOW, HORIZON})

_NOT_SOLVE: frozenset[str] = frozenset({BACKEND, FIX_OPTIMAL_CAPACITIES, *_BUILD_OPERATE})


@dataclass(frozen=True)
class RunParameters:
    backend: str = DEFAULT_BACKEND
    operate: dict[str, Any] = field(default_factory=dict)
    """Passed to ``Model.build`` as its ``operate`` configuration."""
    solve: dict[str, Any] = field(default_factory=dict)
    """Passed to ``Model.solve`` as keyword arguments; Calliope checks each value."""
    fixes_capacities: bool = False


def validate_run_parameters(params: Mapping[str, object], method: str) -> RunParameters:
    accepted = _list_accepted(method)
    unknown = sorted(key for key in params if key not in accepted)
    if unknown:
        named = ", ".join(repr(key) for key in unknown)
        raise SolveError(
            FailureReason.SOLVER_ERROR,
            detail=f"unknown run parameter {named}; accepted: {', '.join(accepted) or 'none'}",
        )
    backend = str(params.get(BACKEND, DEFAULT_BACKEND))
    if backend not in ACCEPTED_BACKENDS:
        raise SolveError(
            FailureReason.SOLVER_ERROR,
            detail=f"backend {backend!r} is not allowed; accepted: {', '.join(ACCEPTED_BACKENDS)}",
        )
    _validate_solver_options(params.get(SOLVER_OPTIONS, {}))
    fixes_capacities = params.get(FIX_OPTIMAL_CAPACITIES)
    if fixes_capacities is not None and not isinstance(fixes_capacities, bool):
        raise SolveError(
            FailureReason.SOLVER_ERROR,
            detail=f"run parameter {FIX_OPTIMAL_CAPACITIES!r} must be true or false",
        )
    operate = {key: value for key, value in params.items() if key in _BUILD_OPERATE}
    if WINDOW in accepted:
        _validate_horizon(operate)
    return RunParameters(
        backend=backend,
        operate=operate,
        solve={key: value for key, value in params.items() if key not in _NOT_SOLVE},
        fixes_capacities=fixes_capacities is True,
    )


def _list_accepted(method: str) -> tuple[str, ...]:
    """A method Calliope does not declare runs plan, as every run did before methods: a run
    stored then may read as ``optimize``."""
    declared = next((held for held in CALLIOPE_METHODS if held.name == method), CALLIOPE_METHODS[0])
    return tuple(option.name for option in declared.options.options)


def _validate_horizon(operate: Mapping[str, Any]) -> None:
    """Calliope keeps of each window only the part before the next window starts, so a
    horizon shorter than its window leaves timesteps no window solves."""
    window = operate.get(WINDOW, OPERATE_SOLVE_OPTIONS.get_option(WINDOW).default)
    horizon = operate.get(HORIZON, OPERATE_SOLVE_OPTIONS.get_option(HORIZON).default)
    try:
        is_shorter = pd.Timedelta(str(horizon)) < pd.Timedelta(str(window))
    except ValueError:
        return
    if is_shorter:
        raise SolveError(
            FailureReason.SOLVER_ERROR,
            detail=f"the horizon {horizon!r} is shorter than the window {window!r}",
        )


def _validate_solver_options(options: object) -> None:
    if not isinstance(options, Mapping):
        raise SolveError(
            FailureReason.SOLVER_ERROR,
            detail=f"run parameter {SOLVER_OPTIONS!r} must map option names to values",
        )
    refused = sorted(str(name) for name in options if name not in ACCEPTED_SOLVER_OPTIONS)
    if refused:
        named = ", ".join(repr(name) for name in refused)
        accepted = ", ".join(ACCEPTED_SOLVER_OPTIONS)
        raise SolveError(
            FailureReason.SOLVER_ERROR,
            detail=f"solver option {named} is not allowed; accepted: {accepted}",
        )
