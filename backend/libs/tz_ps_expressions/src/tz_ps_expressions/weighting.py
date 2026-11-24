"""How a value is reduced over time, stated once for the expression engine and for the
grouped read of values (docs/specs/2026-11-23-chart-query-design.md)."""

from __future__ import annotations

from typing import NamedTuple

from tz_ps_models.snapshot_weightings import OBJECTIVE_WEIGHTING

from tz_ps_expressions.measures import CURRENCY

_PRICE = ("Bus", "marginal_price")


class TimeWeighting(NamedTuple):
    name: str | None
    """The snapshot weighting, or None to count each snapshot 1."""
    is_weighted: bool
    """Whether the stored numbers already carry it, so they sum over time; an unweighted
    value takes its weighted mean."""


def build_time_weighting(
    component_type: str, attribute: str, energy_weighting_name: str | None
) -> TimeWeighting:
    """PyPSA weights a bus's price by the objective weighting, and every other attribute by
    the weighting that counts energy."""
    if (component_type, attribute) == _PRICE:
        return TimeWeighting(OBJECTIVE_WEIGHTING, False)
    return TimeWeighting(energy_weighting_name, False)


def build_measure_weighting(
    energy_weighting_name: str | None, measure_unit: str | None
) -> TimeWeighting:
    """A measure is stored already weighted: money by the objective weighting, every other
    measure by the weighting that counts energy."""
    if measure_unit == CURRENCY:
        return TimeWeighting(OBJECTIVE_WEIGHTING, True)
    return TimeWeighting(energy_weighting_name, True)
