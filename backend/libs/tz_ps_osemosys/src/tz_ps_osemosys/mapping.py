"""Placing one OSeMOSYS parameter into the generic model.

One rule carries the whole framework across, applied to each parameter's index
tuple:

- **the component** is the entity the registry says owns the parameter, named by
  that entity's own index column - ``CapitalCost[REGION,TECHNOLOGY,YEAR]``
  belongs to the technology the ``TECHNOLOGY`` column names;
- **the axis** is ``YEAR``. A parameter indexed by year is a series; one that is
  not is a constant, which is what stops an operating life becoming the same
  number twenty-seven times;
- **the coordinates** are every remaining index column - region, fuel, mode,
  timeslice. Region is one of them, which is what lets two regions hold
  different values for the same technology and attribute instead of colliding.

Parameters belonging to no entity - ``YearSplit``, ``DiscountRate`` - are owned
by the time definition and the model respectively, which the registry says
because tz-osemosys declares them there.
"""

from __future__ import annotations

from dataclasses import dataclass

from tz_ps_osemosys.errors import AmbiguousOwnerError, UnknownParameterError
from tz_ps_osemosys.registry import owners_of_param

YEAR_COLUMN = "YEAR"

# otoole names the second region of a trade link `_REGION` so its CSV columns do
# not clash; the registry records it as LINKED_REGION. OSeMOSYS itself gives the
# position no name - TradeRoute[r,rr,f,y] draws both from the single REGION set -
# so this is where a configuration's column name becomes the coordinate name.
REGISTRY_NAMES = {"_REGION": "LINKED_REGION"}

# tz-osemosys names two entities by its own vocabulary; OSeMOSYS's sets, and so
# the CSV column that names the component, use the older names.
_NAMING_COLUMN = {
    "commodity": "FUEL",
    "impact": "EMISSION",
    "region": "REGION",
    "storage": "STORAGE",
    "technology": "TECHNOLOGY",
    # A trade link is identified by the commodity traded; the two regions it
    # joins are coordinates, not its identity, so several links between
    # different region pairs for one commodity stay distinct.
    "trade": "FUEL",
}

# One of each per network. They own the parameters that name no entity, so there
# is one ownership rule rather than a special case for "belongs to nothing".
SINGLETON_TYPES = ("model", "time_definition")


def _resolve(parameter: str, owners: tuple[str, ...], indices: tuple[str, ...]) -> str:
    """Which of several declared owners a parameter actually belongs to.

    tz-osemosys declares a few parameters on two classes at once - RETagFuel on
    both the commodity and the model - and the registry refuses to pick. The
    index tuple settles it: RETagFuel is indexed by FUEL, so the commodity owns
    it; RETagTechnology is indexed by TECHNOLOGY, so the technology does. An
    owner whose naming column the parameter is not indexed by cannot own it,
    because there would be nothing in a row to name the component.
    """
    if len(owners) == 1:
        return owners[0]
    named = [
        owner
        for owner in owners
        if owner not in SINGLETON_TYPES and _NAMING_COLUMN[owner] in indices
    ]
    if len(named) == 1:
        return named[0]
    raise AmbiguousOwnerError(
        f"{parameter}{list(indices)} is declared by {', '.join(owners)} and its index "
        f"tuple does not settle which; the caller must choose."
    )


@dataclass(frozen=True)
class Placement:
    """Where one parameter's values belong."""

    component_type: str
    naming_column: str | None
    """The index column holding the component's name, or None for a singleton."""
    coordinates: tuple[tuple[str, str], ...]
    """(column to read from a row, name to store the coordinate under).

    The two differ only where a configuration and the registry call the same
    position different things - otoole's ``_REGION`` is the registry's
    ``LINKED_REGION``."""
    varies_over_time: bool


def placement(parameter: str, indices: tuple[str, ...]) -> Placement:
    """Where a parameter's values belong, from its index tuple.

    Raises when the registry does not know the parameter, or knows it under more
    than one owner - both are better answered by the caller than guessed at.
    """
    owners = owners_of_param(parameter)
    if not owners:
        raise UnknownParameterError(
            f"{parameter} is not an OSeMOSYS parameter the registry knows, so there "
            f"is nothing to say which component its values belong to."
        )
    component_type = _resolve(parameter, owners, indices)
    naming_column = None if component_type in SINGLETON_TYPES else _NAMING_COLUMN[component_type]
    coordinates = tuple(
        (column, REGISTRY_NAMES.get(column, column))
        for column in indices
        if column != YEAR_COLUMN and column != naming_column
    )
    return Placement(
        component_type=component_type,
        naming_column=naming_column,
        coordinates=coordinates,
        varies_over_time=YEAR_COLUMN in indices,
    )
