"""The measures a solve computes and stores per component: each declared once, with the
unit its values are in, whether it varies over time, and the frameworks that provide it."""

from __future__ import annotations

from dataclasses import dataclass

from tz_ps_expressions._dimensions import COMPONENTS, TIME

PYPSA = "pypsa"

MEGAWATT = "MW"
MEGAWATT_HOUR = "MWh"
CURRENCY = "currency"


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
