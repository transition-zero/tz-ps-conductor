"""The measures a solve computes and stores per component, and the built-in derived values
worked out from them on request: each declared once, with the unit its values are in,
whether it varies over time, and the frameworks that provide it."""

from __future__ import annotations

from collections.abc import Mapping
from dataclasses import dataclass, field
from typing import Protocol, TypeVar

from tz_ps_expressions._dimensions import COMPONENTS, TIME
from tz_ps_expressions._functions import find_function

PYPSA = "pypsa"
CALLIOPE = "calliope"

MEGAWATT = "MW"
MEGAWATT_HOUR = "MWh"
CURRENCY = "currency"
PER_UNIT = "p.u."
CURRENCY_PER_MEGAWATT_HOUR = "currency/MWh"
TONNE = "t"

# Calliope fixes no units, so a model may be in kW or GWh; its registry names them in words.
POWER = "power"
ENERGY = "energy"
COST = "cost"
UNITLESS = "unitless"


@dataclass(frozen=True)
class Measure:
    name: str
    description: str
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
    component_types: frozenset[str] | None = None
    """The types a measure has rows of, such as a price only buses have; None for every
    type. A client lists the measure only on the types named."""
    grids_read: int | None = None
    """How many grids of one value per component and timestep working it out reads, where
    that is not one grid of the measure itself."""
    grids_read_in_mean: int | None = None
    """As ``grids_read``, inside a mean over time, where that reads more."""

    def get_unit(self, framework: str) -> str:
        return self.framework_units.get(framework.strip().lower(), self.unit)

    @property
    def arguments(self) -> tuple[str, ...]:
        """In the notation of ``FunctionSignature.arguments``."""
        return ("components?",) if self.is_per_component else ()

    @property
    def dimensions(self) -> tuple[str, ...]:
        if not self.is_per_component:
            return ()
        return (COMPONENTS, TIME) if self.is_over_time else (COMPONENTS,)


MEASURES = (
    Measure(
        "optimal_capacity",
        "The capacity the solve chose for each component.",
        MEGAWATT,
        False,
        frozenset({PYPSA, CALLIOPE}),
        framework_units={CALLIOPE: POWER},
    ),
    Measure(
        "installed_capacity",
        "The capacity each component had before the solve.",
        MEGAWATT,
        False,
        frozenset({PYPSA}),
    ),
    Measure(
        "optimal_energy_capacity",
        "The energy capacity the solve chose for each store and storage unit.",
        MEGAWATT_HOUR,
        False,
        frozenset({PYPSA}),
        component_types=frozenset({"Store", "StorageUnit"}),
    ),
    Measure(
        "installed_energy_capacity",
        "The energy capacity each store and storage unit had before the solve.",
        MEGAWATT_HOUR,
        False,
        frozenset({PYPSA}),
        component_types=frozenset({"Store", "StorageUnit"}),
    ),
    Measure(
        "supply",
        "The energy each component put into the system in each timestep.",
        MEGAWATT_HOUR,
        True,
        frozenset({PYPSA, CALLIOPE}),
        framework_units={CALLIOPE: ENERGY},
    ),
    Measure(
        "withdrawal",
        "The energy each component took out of the system in each timestep.",
        MEGAWATT_HOUR,
        True,
        frozenset({PYPSA, CALLIOPE}),
        framework_units={CALLIOPE: ENERGY},
    ),
    Measure(
        "capex",
        "The capital cost of each component's capacity.",
        CURRENCY,
        False,
        frozenset({PYPSA, CALLIOPE}),
        framework_units={CALLIOPE: COST},
    ),
    Measure(
        "opex",
        "The operating cost of each component in each timestep.",
        CURRENCY,
        True,
        frozenset({PYPSA, CALLIOPE}),
        framework_units={CALLIOPE: COST},
        # A mean of opex also reads each start-up and shut-down, and its cost.
        grids_read_in_mean=5,
    ),
    Measure(
        "start_up_opex",
        "The start-up cost each component paid in each timestep, which opex includes.",
        CURRENCY,
        True,
        frozenset({PYPSA}),
    ),
    Measure(
        "shut_down_opex",
        "The shut-down cost each component paid in each timestep, which opex includes.",
        CURRENCY,
        True,
        frozenset({PYPSA}),
    ),
    Measure(
        "revenue",
        "What each component earned at the market price in each timestep.",
        CURRENCY,
        True,
        frozenset({PYPSA}),
        is_priced=True,
    ),
    Measure(
        "congestion_rent",
        "What each line earned from the price difference between its buses, in each timestep.",
        CURRENCY,
        True,
        frozenset({PYPSA}),
        is_priced=True,
        component_types=frozenset({"Line"}),
    ),
    Measure(
        "load_weighted_price",
        "Each bus's price over the horizon, weighted at each timestep by the objective "
        "weighting and by all that the bus withdraws.",
        CURRENCY_PER_MEGAWATT_HOUR,
        False,
        frozenset({PYPSA}),
        is_priced=True,
        component_types=frozenset({"Bus"}),
    ),
)


def find_measure(name: str) -> Measure | None:
    return next((measure for measure in MEASURES if measure.name == name), None)


def list_framework_measures(framework: str) -> list[Measure]:
    return list_provided(MEASURES, framework)


class FrameworkKeyed(Protocol):
    # A read-only property, not an attribute: a frozen dataclass cannot satisfy a
    # Protocol that declares a settable one.
    @property
    def frameworks(self) -> frozenset[str]: ...


_Declared = TypeVar("_Declared", bound=FrameworkKeyed)


def list_provided(declared: tuple[_Declared, ...], framework: str) -> list[_Declared]:
    """Shared by the measures, the built-ins and the figures, so one spelling of a
    framework name matches all three."""
    normalised = framework.strip().lower()
    return [held for held in declared if normalised in held.frameworks]


BUILT_INS = (
    Measure(
        "capacity_factor",
        "The supply over the horizon as a share of what the optimal capacity could supply.",
        PER_UNIT,
        False,
        frozenset({PYPSA, CALLIOPE}),
        framework_units={CALLIOPE: UNITLESS},
        grids_read=1,
    ),
    Measure(
        "curtailment",
        "The energy each component could have supplied but did not, in each timestep.",
        MEGAWATT_HOUR,
        True,
        frozenset({PYPSA}),
        grids_read=2,
    ),
    Measure(
        "market_value",
        "The average price each component's supply earned, which is revenue over supply.",
        CURRENCY_PER_MEGAWATT_HOUR,
        False,
        frozenset({PYPSA}),
        is_priced=True,
        grids_read=2,
    ),
)
"""``capacity_factor``: supply over the horizon over optimal capacity times the total
timestep weight. ``curtailment``: what the component, a generator or a link, could have
supplied (``p_max_pu`` times ``p_nom_opt``) less what it did (``p``), each timestep.
``market_value``: revenue over supply. A component a measure holds no row of, or whose
divisor is zero, is a gap."""


def find_built_in(name: str) -> Measure | None:
    return next((built_in for built_in in BUILT_INS if built_in.name == name), None)


def _read_function_description(name: str) -> str:
    signature = find_function(name)
    assert signature is not None
    return signature.description


RUN_LEVEL_BUILT_INS = (
    Measure(
        "total_timestep_weight",
        _read_function_description("total_timestep_weight"),
        UNITLESS,
        False,
        frozenset({PYPSA, CALLIOPE}),
        is_per_component=False,
    ),
    Measure(
        "objective",
        _read_function_description("objective"),
        CURRENCY,
        False,
        frozenset({PYPSA, CALLIOPE}),
        is_per_component=False,
        framework_units={CALLIOPE: COST},
    ),
)
"""Declared for their units alone: the checker and the evaluator handle
``total_timestep_weight()`` and ``objective()`` by name, as the grammar's ``run_level``
functions."""


def list_framework_built_ins(framework: str) -> list[Measure]:
    return list_provided((*BUILT_INS, *RUN_LEVEL_BUILT_INS), framework)
