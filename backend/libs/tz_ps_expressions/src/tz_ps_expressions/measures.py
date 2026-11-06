"""The measures a solve computes and stores per component, and the built-in derived values
worked out from them on request: each declared once, with the unit its values are in,
whether it varies over time, and the frameworks that provide it."""

from __future__ import annotations

from collections.abc import Mapping
from dataclasses import dataclass, field

from tz_ps_expressions._dimensions import COMPONENTS, TIME

PYPSA = "pypsa"
CALLIOPE = "calliope"

MEGAWATT = "MW"
MEGAWATT_HOUR = "MWh"
CURRENCY = "currency"
PER_UNIT = "p.u."
CURRENCY_PER_MEGAWATT_HOUR = "currency/MWh"
HOUR = "h"

# Calliope fixes no units, so a model may be in kW or GWh; its registry names them in words.
POWER = "power"
ENERGY = "energy"
COST = "cost"
UNITLESS = "unitless"


@dataclass(frozen=True)
class Measure:
    name: str
    unit: str
    """The base unit, on a framework ``framework_units`` does not name. A value is never
    converted; a client scales it for display."""
    is_over_time: bool
    frameworks: frozenset[str]
    """Each framework's name lowercased, as the framework registry keys it."""
    is_priced: bool = False
    """Worked out from prices, so a framework that reports none cannot provide it."""
    is_per_component: bool = True
    """False for one number for the whole run."""
    framework_units: Mapping[str, str] = field(default_factory=dict, hash=False)
    """The unit on a framework that reports its own, keyed as ``frameworks`` is."""

    def get_unit(self, framework: str) -> str:
        return self.framework_units.get(framework.strip().lower(), self.unit)

    @property
    def dimensions(self) -> tuple[str, ...]:
        if not self.is_per_component:
            return ()
        return (COMPONENTS, TIME) if self.is_over_time else (COMPONENTS,)


MEASURES = (
    Measure(
        "optimal_capacity",
        MEGAWATT,
        False,
        frozenset({PYPSA, CALLIOPE}),
        framework_units={CALLIOPE: POWER},
    ),
    Measure("installed_capacity", MEGAWATT, False, frozenset({PYPSA})),
    Measure(
        "supply",
        MEGAWATT_HOUR,
        True,
        frozenset({PYPSA, CALLIOPE}),
        framework_units={CALLIOPE: ENERGY},
    ),
    Measure(
        "withdrawal",
        MEGAWATT_HOUR,
        True,
        frozenset({PYPSA, CALLIOPE}),
        framework_units={CALLIOPE: ENERGY},
    ),
    Measure(
        "capex", CURRENCY, False, frozenset({PYPSA, CALLIOPE}), framework_units={CALLIOPE: COST}
    ),
    Measure("opex", CURRENCY, True, frozenset({PYPSA, CALLIOPE}), framework_units={CALLIOPE: COST}),
    Measure("revenue", CURRENCY, True, frozenset({PYPSA}), is_priced=True),
)


def find_measure(name: str) -> Measure | None:
    return next((measure for measure in MEASURES if measure.name == name), None)


def list_framework_measures(framework: str) -> list[Measure]:
    return _list_provided(MEASURES, framework)


def _list_provided(declared: tuple[Measure, ...], framework: str) -> list[Measure]:
    normalised = framework.strip().lower()
    return [measure for measure in declared if normalised in measure.frameworks]


BUILT_INS = (
    Measure(
        "capacity_factor",
        PER_UNIT,
        False,
        frozenset({PYPSA, CALLIOPE}),
        framework_units={CALLIOPE: UNITLESS},
    ),
    Measure("curtailment", MEGAWATT_HOUR, True, frozenset({PYPSA})),
    Measure("market_value", CURRENCY_PER_MEGAWATT_HOUR, False, frozenset({PYPSA}), is_priced=True),
)
"""``capacity_factor``: supply over the horizon over optimal capacity times its hours.
``curtailment``: what the component, a generator or a link, could have supplied (``p_max_pu`` times
``p_nom_opt``) less what it did (``p``), each timestep. ``market_value``: revenue over
supply. A component a measure holds no row of, or whose divisor is zero, is a gap."""


def find_built_in(name: str) -> Measure | None:
    return next((built_in for built_in in BUILT_INS if built_in.name == name), None)


RUN_LEVEL_BUILT_INS = (
    Measure("hours", HOUR, False, frozenset({PYPSA, CALLIOPE}), is_per_component=False),
    Measure(
        "objective",
        CURRENCY,
        False,
        frozenset({PYPSA, CALLIOPE}),
        is_per_component=False,
        framework_units={CALLIOPE: COST},
    ),
)
"""Declared for their units alone: the checker and the evaluator handle ``hours()`` and
``objective()`` by name, as the grammar's ``run_level`` functions."""


def list_framework_built_ins(framework: str) -> list[Measure]:
    return _list_provided((*BUILT_INS, *RUN_LEVEL_BUILT_INS), framework)
