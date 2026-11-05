"""The measures a solve computes and stores per component, and the built-in derived values
worked out from them on request: each declared once, with the unit its values are in,
whether it varies over time, and the frameworks that provide it."""

from __future__ import annotations

from dataclasses import dataclass

from tz_ps_expressions._dimensions import COMPONENTS, TIME

PYPSA = "pypsa"

MEGAWATT = "MW"
MEGAWATT_HOUR = "MWh"
CURRENCY = "currency"
PER_UNIT = "p.u."
CURRENCY_PER_MEGAWATT_HOUR = "currency/MWh"


@dataclass(frozen=True)
class Measure:
    name: str
    unit: str
    """The base unit. A value is never converted; a client scales it for display."""
    is_over_time: bool
    frameworks: frozenset[str]
    """Each framework's name lowercased, as the framework registry keys it."""

    @property
    def dimensions(self) -> tuple[str, ...]:
        return (COMPONENTS, TIME) if self.is_over_time else (COMPONENTS,)


MEASURES = (
    Measure("optimal_capacity", MEGAWATT, False, frozenset({PYPSA})),
    Measure("installed_capacity", MEGAWATT, False, frozenset({PYPSA})),
    Measure("supply", MEGAWATT_HOUR, True, frozenset({PYPSA})),
    Measure("withdrawal", MEGAWATT_HOUR, True, frozenset({PYPSA})),
    Measure("capex", CURRENCY, False, frozenset({PYPSA})),
    Measure("opex", CURRENCY, True, frozenset({PYPSA})),
    Measure("revenue", CURRENCY, True, frozenset({PYPSA})),
)


def find_measure(name: str) -> Measure | None:
    return next((measure for measure in MEASURES if measure.name == name), None)


def list_framework_measures(framework: str) -> list[Measure]:
    normalised = framework.strip().lower()
    return [measure for measure in MEASURES if normalised in measure.frameworks]


BUILT_INS = (
    Measure("capacity_factor", PER_UNIT, False, frozenset({PYPSA})),
    Measure("curtailment", MEGAWATT_HOUR, True, frozenset({PYPSA})),
    Measure("market_value", CURRENCY_PER_MEGAWATT_HOUR, False, frozenset({PYPSA})),
)
"""``capacity_factor``: supply over the horizon over optimal capacity times its hours.
``curtailment``: what the component, a generator or a link, could have supplied (``p_max_pu`` times
``p_nom_opt``) less what it did (``p``), each timestep. ``market_value``: revenue over
supply. A component a measure holds no row of, or whose divisor is zero, is a gap."""


def find_built_in(name: str) -> Measure | None:
    return next((built_in for built_in in BUILT_INS if built_in.name == name), None)
