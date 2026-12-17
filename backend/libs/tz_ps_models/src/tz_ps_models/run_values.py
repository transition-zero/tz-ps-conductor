"""The long table a run's values are handed over and stored as: the measures a solve
computed, and, for its constraints that have a row per cell, each cell's dual, value and
slack, and whether it binds."""

from __future__ import annotations

from collections.abc import Mapping
from dataclasses import dataclass, field
from enum import StrEnum
from typing import NamedTuple

from tz_ps_models.attribute_names import build_member_name

RUN_VALUES_COLUMNS = (
    "kind",
    "name",
    "component_type",
    "component_name",
    "bus",
    "timestep_index",
    "value",
    "coordinates",
)
"""One row per single number, in this column order, as ``SERIES_COLUMNS`` is.

``timestep_index`` is NULL on the row holding a value's total over the horizon, and a
value that does not vary over time has that row alone. ``component_type`` and
``component_name`` are NULL on a value that belongs to no component.

``bus`` is where the row's value is, as the framework attributes it, whatever the
framework calls the place: the key ``Framework.location_key`` names reads it. Do not rename
the column, because an older app must read a newer file. A component can have one row per
place, as a PyPSA branch's supply has one per port, and its rows then sum to its own value.
``bus`` is NULL where the writer gave none, and a file written before the column existed
lacks it.

``coordinates`` names the label of each dimension the row's value is for, as
``build_coordinates_text`` spells them. A network that holds a dimension holds a set of
rows for each label, and no reader may add two sets together. It is NULL on a network that
holds no dimension, and a file written before the column existed lacks it.
"""


def build_coordinates_text(coordinates: Mapping[str, str]) -> str | None:
    """What the ``coordinates`` column holds for ``coordinates``: what a member name holds
    between its brackets, ``{dimension}={key}`` with a comma between two, and None for
    none."""
    if not coordinates:
        return None
    return build_member_name("", coordinates)[1:-1]


COMPUTED_MEASURES_KEY = "computed_measures"
"""The parquet key-value metadata entry naming, comma-separated, every measure the file's
writer computed, including one that yielded no rows. Without it a measure with no rows
reads as never computed, and a backfill would compute it at every start-up."""


FAILED_MEASURES_KEY = "failed_measures"
"""The parquet key-value metadata entry holding, as a JSON object keyed by measure, each
``MeasureFailure`` recorded on the version and not since computed."""


class MeasureFailure(NamedTuple):
    """A measure a backfill could not work out for a version."""

    measure: str
    reason: str
    retry_key: str
    """Under another key the measure is tried again."""


class RunValueKind(StrEnum):
    """A ``BINDING`` value is 1 where the cell binds and 0 where it does not, so a total
    counts the cells that bind. ``VALUE`` and ``SLACK`` are as the single-row metadata keys
    ``build_constraint_value_key`` and ``build_constraint_slack_key`` define them."""

    MEASURE = "measure"
    DUAL = "dual"
    BINDING = "binding"
    VALUE = "value"
    SLACK = "slack"


class RunValueName(NamedTuple):
    """One value a run holds, whatever its components and timesteps."""

    kind: RunValueKind
    name: str


COMPONENT_TYPE_KEY = "component_type"

COMPONENT_KEY = "component"


@dataclass(frozen=True)
class RunValuesQuery:
    """Which run values a read keeps, and how it groups them.

    A key in ``filters`` or ``group_by`` is ``COMPONENT_TYPE_KEY``, ``COMPONENT_KEY``, one
    of the framework's ``measure_keys``, read from the fields it names, or an attribute the
    components hold as one value, such as ``carrier``, read as text.
    The framework's ``location_key`` reads each row's own ``bus``, so a PyPSA branch
    counts at the bus of each port, and a row with none reads its component's field. A
    row whose key reads nothing groups under None, and no filter keeps it. ``filters``
    keeps the rows that read one of the values given under every key.
    An empty ``names`` keeps every name.
    """

    kind: RunValueKind = RunValueKind.MEASURE
    names: frozenset[str] = frozenset()
    filters: Mapping[str, frozenset[str]] = field(default_factory=dict)
    group_by: tuple[str, ...] = (COMPONENT_TYPE_KEY, COMPONENT_KEY)
    is_over_time: bool = False
    """Whether each group carries its values per timestep beside its total."""
    coordinates: Mapping[str, str] = field(default_factory=dict)
    """The label of each dimension whose rows the read keeps. With none it keeps the rows
    that name no label, which a network that holds a dimension has none of."""


@dataclass(frozen=True)
class RunValueGroup:
    """The sum of one run value over the components of one group."""

    name: str
    group: tuple[str | None, ...]
    """One value per key of the query's ``group_by``, in its order."""
    total: float
    values: tuple[float | None, ...] | None
    """Per timestep, one for each of the run's, with None where no component of the group
    holds a row; or None when the query asked for none or the value does not vary over
    time."""


@dataclass(frozen=True)
class RunValueTable:
    framework_name: str
    timesteps: tuple[str, ...]
    groups: tuple[RunValueGroup, ...]
