"""Which OSeMOSYS values may vary over time.

PyPSA gets this from a generated component table that marks each field as
static or static-or-series. OSeMOSYS has no such table, but it does not need a
hand-written list either: a parameter varies over time exactly when its index
columns carry ``YEAR``, and the registry records those columns. ``CapitalCost``
is indexed by region, technology and year, so it varies; ``OperationalLife`` is
indexed by region and technology only, so it does not and is held as a constant.
"""

from __future__ import annotations

from functools import cache

from tz_ps_osemosys.registry import columns_for_param, load_registry

YEAR_COLUMN = "YEAR"


def varies_over_time(parameter: str) -> bool:
    """Whether a parameter's values change from one year to the next."""
    columns = columns_for_param(parameter)
    return columns is not None and YEAR_COLUMN in columns


@cache
def series_capable(component_type: str) -> frozenset[str]:
    """The attributes of a component type that may carry a per-year series."""
    parameters = load_registry()["entities"].get(component_type, {})
    return frozenset(name for name in parameters if varies_over_time(name))
