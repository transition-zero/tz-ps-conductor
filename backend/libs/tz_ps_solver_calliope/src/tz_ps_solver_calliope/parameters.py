from __future__ import annotations

from collections.abc import Mapping
from dataclasses import dataclass, field
from typing import Any

from tz_ps_calliope.solve_options import (
    ACCEPTED_BACKENDS,
    ACCEPTED_PARAMETERS,
    ACCEPTED_SOLVER_OPTIONS,
    BACKEND,
    DEFAULT_BACKEND,
    SOLVER_OPTIONS,
)
from tz_ps_models import FailureReason
from tz_ps_ports import SolveError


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
    backend = str(params.get(BACKEND, DEFAULT_BACKEND))
    if backend not in ACCEPTED_BACKENDS:
        raise SolveError(
            FailureReason.SOLVER_ERROR,
            detail=f"backend {backend!r} is not allowed; accepted: {', '.join(ACCEPTED_BACKENDS)}",
        )
    _validate_solver_options(params.get(SOLVER_OPTIONS, {}))
    return RunParameters(
        backend=backend,
        solve={key: value for key, value in params.items() if key != BACKEND},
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
