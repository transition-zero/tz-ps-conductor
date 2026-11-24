"""How a value is reduced over time, stated once for the expression engine and for the
grouped read of values (docs/specs/2026-11-23-chart-query-design.md)."""

from __future__ import annotations

from typing import NamedTuple

from tz_ps_expressions.measures import CURRENCY

OBJECTIVE_WEIGHTING = "objective"

_PRICE = ("Bus", "marginal_price")


class TimeWeighting(NamedTuple):
    name: str | None
    """The snapshot weighting, or None to count each snapshot 1."""
    is_weighted: bool
    """Whether the stored numbers already carry it, so they sum over time; an unweighted
    value takes its weighted mean."""


def build_time_weighting(
    component_type: str,
    name: str,
    energy_weighting_name: str | None,
    measure_unit: str | None = None,
) -> TimeWeighting:
    """``measure_unit`` is the unit of a measure, and None for an attribute. PyPSA weights
    a bus's price and money by the objective weighting, and every other value by the
    weighting that counts energy; a measure is stored already weighted."""
    if measure_unit is not None:
        return TimeWeighting(
            OBJECTIVE_WEIGHTING if measure_unit == CURRENCY else energy_weighting_name, True
        )
    if (component_type, name) == _PRICE:
        return TimeWeighting(OBJECTIVE_WEIGHTING, False)
    return TimeWeighting(energy_weighting_name, False)
