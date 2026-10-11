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
    return RunParameters(
        backend=str(params.get(_BACKEND, DEFAULT_BACKEND)),
        solve={key: value for key, value in params.items() if key != _BACKEND},
    )
