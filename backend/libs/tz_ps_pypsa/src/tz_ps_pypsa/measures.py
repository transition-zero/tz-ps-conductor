from __future__ import annotations

from tz_ps_models import BuiltIn, Measure

_MEGAWATT = "MW"
_MEGAWATT_HOUR = "MWh"
MONEY_UNIT = "currency"
_CURRENCY_PER_MEGAWATT_HOUR = f"{MONEY_UNIT}/MWh"

_POWER_CAPACITY_TYPES = frozenset(
    {
        "Generator",
        "Line",
        "Link",
        "Load",
        "Process",
        "ShuntImpedance",
        "StorageUnit",
        "Transformer",
    }
)
"""Every branch and one-port type but ``Store``, whose capacity is its ``e_nom`` in MWh."""

_STORAGE_TYPES = frozenset({"Store", "StorageUnit"})

MEASURES = (
    Measure(
        name="optimal_capacity",
        description="The capacity the solve chose for each component.",
        unit=_MEGAWATT,
        is_over_time=False,
        component_types=_POWER_CAPACITY_TYPES,
    ),
    Measure(
        name="installed_capacity",
        description="The capacity each component had before the solve.",
        unit=_MEGAWATT,
        is_over_time=False,
        component_types=_POWER_CAPACITY_TYPES,
    ),
    Measure(
        name="optimal_energy_capacity",
        description="The energy capacity the solve chose for each store and storage unit.",
        unit=_MEGAWATT_HOUR,
        is_over_time=False,
        component_types=_STORAGE_TYPES,
    ),
    Measure(
        name="installed_energy_capacity",
        description="The energy capacity each store and storage unit had before the solve.",
        unit=_MEGAWATT_HOUR,
        is_over_time=False,
        component_types=_STORAGE_TYPES,
    ),
    Measure(
        name="supply",
        description="The energy each component put into the system in each timestep.",
        unit=_MEGAWATT_HOUR,
        is_over_time=True,
    ),
    Measure(
        name="withdrawal",
        description="The energy each component took out of the system in each timestep.",
        unit=_MEGAWATT_HOUR,
        is_over_time=True,
    ),
    Measure(
        name="capex",
        description="The capital cost of each component's capacity.",
        unit=MONEY_UNIT,
        is_over_time=False,
        is_money=True,
    ),
    Measure(
        name="opex",
        description="The operating cost of each component in each timestep.",
        unit=MONEY_UNIT,
        is_over_time=True,
        is_money=True,
        # A mean of opex also reads each start-up and shut-down, and its cost.
        grids_read_in_mean=5,
    ),
    Measure(
        name="start_up_opex",
        description=(
            "The start-up cost each component paid in each timestep, which opex includes."
        ),
        unit=MONEY_UNIT,
        is_over_time=True,
        is_money=True,
    ),
    Measure(
        name="shut_down_opex",
        description=(
            "The shut-down cost each component paid in each timestep, which opex includes."
        ),
        unit=MONEY_UNIT,
        is_over_time=True,
        is_money=True,
    ),
    Measure(
        name="revenue",
        description="What each component earned at the market price in each timestep.",
        unit=MONEY_UNIT,
        is_over_time=True,
        is_money=True,
        is_priced=True,
    ),
    Measure(
        name="congestion_rent",
        description=(
            "What each line earned from the price difference between its buses, in each timestep."
        ),
        unit=MONEY_UNIT,
        is_over_time=True,
        is_money=True,
        is_priced=True,
        component_types=frozenset({"Line"}),
    ),
    Measure(
        name="load_weighted_price",
        description=(
            "Each bus's price over the horizon, weighted at each timestep by the objective "
            "weighting and by all that the bus withdraws."
        ),
        unit=_CURRENCY_PER_MEGAWATT_HOUR,
        is_over_time=False,
        is_priced=True,
        component_types=frozenset({"Bus"}),
    ),
)

BUILT_INS = (
    BuiltIn(
        name="curtailment",
        description=(
            "The energy each component could have supplied but did not, in each timestep."
        ),
        unit=_MEGAWATT_HOUR,
        formula="{components}.p_max_pu * {components}.p_nom_opt - {components}.p",
        # Of Generator, Link and Store, the types that hold all three attributes.
        component_types=frozenset({"Generator", "Link"}),
        is_energy=True,
    ),
)
