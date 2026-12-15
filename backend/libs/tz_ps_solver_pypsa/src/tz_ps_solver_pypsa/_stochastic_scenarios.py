from __future__ import annotations

from collections.abc import Sequence
from typing import Final

from tz_ps_models import FailureReason, NetworkModel
from tz_ps_ports import SolveError
from tz_ps_pypsa.stochastic_scenarios import (
    NO_CONSTRAINTS_WITH_STOCHASTIC_SCENARIOS,
    NO_STOCHASTIC_SCENARIOS,
    find_stochastic_scenarios,
)

SHADOW_PRICES_NOT_REPORTED: Final = (
    "This network holds stochastic scenarios and a global constraint. PyPSA reports no "
    "shadow price of a limit for such a network, so the solve reports the bus prices and "
    "no other shadow price."
)

_NO_MEASURES: Final = (
    "This network holds stochastic scenarios, and no measure is worked out for such a network."
)


def has_stochastic_scenarios(model: NetworkModel) -> bool:
    return find_stochastic_scenarios(model) is not None


def validate_no_stochastic_scenarios(model: NetworkModel) -> None:
    """The server refuses these at submission. This holds for a request that reaches the
    solver another way."""
    if has_stochastic_scenarios(model):
        raise SolveError(FailureReason.INVALID, detail=NO_STOCHASTIC_SCENARIOS.unmet_detail)


def validate_optimize_of_stochastic_scenarios(model: NetworkModel, ticked: Sequence[str]) -> None:
    if not has_stochastic_scenarios(model):
        return
    if model.constraints:
        raise SolveError(
            FailureReason.INVALID, detail=NO_CONSTRAINTS_WITH_STOCHASTIC_SCENARIOS.unmet_detail
        )
    if ticked:
        named = " and ".join(ticked)
        raise SolveError(
            FailureReason.INVALID,
            detail=(
                f"{named} cannot run on a network that holds stochastic scenarios. Clear "
                "the option and solve again."
            ),
        )


def validate_measures_of_stochastic_scenarios(model: NetworkModel) -> None:
    if has_stochastic_scenarios(model):
        raise SolveError(FailureReason.INVALID, detail=_NO_MEASURES)
