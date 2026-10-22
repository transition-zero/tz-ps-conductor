from __future__ import annotations

from collections.abc import Mapping
from dataclasses import dataclass, field
from typing import cast

from pydantic import JsonValue
from tz_ps_models import FailureReason, InvalidSolveParamsError
from tz_ps_ports import SolveError
from tz_ps_sienna.solve_options import (
    SIENNA_SOLVE_OPTIONS,
    SOLVER_OPTIONS,
    TIME_LIMIT,
    USE_SLACKS,
)

JsonScalar = str | int | float | bool


@dataclass(frozen=True)
class RunParameters:
    use_slacks: bool = False
    time_limit: float | None = None
    solver_options: dict[str, JsonScalar] = field(default_factory=dict)

    def build_document(self) -> dict[str, object]:
        """``params.json``, whose ``solver_options`` the runtime passes to HiGHS unchecked."""
        document: dict[str, object] = {
            USE_SLACKS: self.use_slacks,
            SOLVER_OPTIONS: dict(self.solver_options),
        }
        if self.time_limit is not None:
            document[TIME_LIMIT] = self.time_limit
        return document


def read_run_parameters(params: Mapping[str, object]) -> RunParameters:
    """The submission checks the params too, but a client can reach the runner without that
    check, and some HiGHS options write files, so they are checked again here, just before
    the runtime is given them."""
    held = cast(Mapping[str, JsonValue], params)
    try:
        SIENNA_SOLVE_OPTIONS.validate_params(held)
    except InvalidSolveParamsError as error:
        raise SolveError(FailureReason.SOLVER_ERROR, str(error)) from error
    time_limit = held.get(TIME_LIMIT)
    options = held.get(SOLVER_OPTIONS) or {}
    assert isinstance(options, dict)
    return RunParameters(
        use_slacks=held.get(USE_SLACKS) is True,
        time_limit=None if time_limit is None else float(cast(float, time_limit)),
        solver_options={str(key): cast(JsonScalar, value) for key, value in options.items()},
    )
