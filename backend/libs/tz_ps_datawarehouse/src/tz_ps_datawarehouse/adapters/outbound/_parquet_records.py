"""The row form a run's results take on disk, and the conversion either way.

Parquet holds doubles, so the ``ExtendedFloat`` sentinels a solver reports for a
non-finite value become real NaN and infinities on the way in and sentinels again on
the way out.
"""

from __future__ import annotations

import json
import math
from collections.abc import Iterable, Mapping, Sequence
from typing import Any

from tz_ps_models import ComponentKey, ExtendedFloat, Parameter
from tz_ps_models.parameter import ValueKind, normalise_coordinates

# One row per single number, so an attribute filter and a timestep window are both
# predicates DuckDB pushes into the parquet reader.
PARAMETER_COLUMNS = (
    "component_type VARCHAR",
    "component_name VARCHAR",
    "attribute VARCHAR",
    "coordinates VARCHAR",
    "value_kind VARCHAR",
    "timestep_index INTEGER",
    "value DOUBLE",
)

ATTRIBUTE_COLUMNS = ("name VARCHAR", "value DOUBLE")

META_COLUMNS = ("framework_name VARCHAR", "timesteps VARCHAR[]")


def parameter_rows(
    parameters: Mapping[ComponentKey, tuple[Parameter, ...]],
) -> list[tuple[Any, ...]]:
    """Sorted by attribute first, so a parquet row group's statistics prune on the
    filter every chart read carries."""
    rows = [
        (
            key.component_type,
            key.name,
            parameter.attribute,
            parameter.coordinates_key,
            parameter.value_kind.value,
            index,
            to_number(value),
        )
        for key, parameters_of in parameters.items()
        for parameter in parameters_of
        for index, value in enumerate(parameter.values)
    ]
    return sorted(rows, key=lambda row: (row[2], row[0], row[1], row[3], row[5]))


def attribute_rows(attributes: Iterable[tuple[str, ExtendedFloat]]) -> list[tuple[str, float]]:
    return [(name, to_number(value)) for name, value in attributes]


def to_number(value: ExtendedFloat) -> float:
    return float(value)


def to_value(number: float) -> ExtendedFloat:
    if math.isnan(number):
        return "NaN"
    if math.isinf(number):
        return "Infinity" if number > 0 else "-Infinity"
    return number


def parameters_by_component(
    rows: Sequence[tuple[Any, ...]],
) -> dict[ComponentKey, tuple[Parameter, ...]]:
    """Rebuild one Parameter per (component, attribute, coordinates), taking the rows
    in the timestep order the query returned them in."""
    values: dict[tuple[str, str, str, str, str], list[ExtendedFloat]] = {}
    for component_type, component_name, attribute, coordinates, value_kind, _, value in rows:
        identity = (component_type, component_name, attribute, coordinates, value_kind)
        values.setdefault(identity, []).append(to_value(value))

    grouped: dict[ComponentKey, list[Parameter]] = {}
    for (
        component_type,
        component_name,
        attribute,
        coordinates,
        value_kind,
    ), numbers in values.items():
        key = ComponentKey(name=component_name, component_type=component_type)
        grouped.setdefault(key, []).append(
            Parameter(
                attribute=attribute,
                coordinates=normalise_coordinates(json.loads(coordinates)),
                value_kind=ValueKind(value_kind),
                values=tuple(numbers),
            )
        )
    return {key: tuple(parameters) for key, parameters in grouped.items()}
