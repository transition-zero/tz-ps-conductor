from __future__ import annotations

from tz_ps_models import Measure

# Calliope fixes no units, so a model may be in kW or GWh; its registry names them in words.
_POWER = "power"
_ENERGY = "energy"
MONEY_UNIT = "cost"
_UNITLESS = "unitless"

MEASURES = (
    Measure(
        name="optimal_capacity",
        description="The capacity the solve chose for each component.",
        unit=_POWER,
        is_over_time=False,
    ),
    Measure(
        name="supply",
        description="The energy each component put into the system in each timestep.",
        unit=_ENERGY,
        is_over_time=True,
    ),
    Measure(
        name="withdrawal",
        description="The energy each component took out of the system in each timestep.",
        unit=_ENERGY,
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
)

BUILT_INS = (
    Measure(
        name="capacity_factor",
        description=(
            "The supply over the horizon as a share of what the optimal capacity could supply."
        ),
        unit=_UNITLESS,
        is_over_time=False,
        grids_read=1,
    ),
)
