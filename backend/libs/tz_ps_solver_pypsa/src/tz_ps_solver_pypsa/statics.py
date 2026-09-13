"""NetworkModel <-> pypsa.Network conversion: build the problem, read the solution back.

Typed against the real pypsa API (this package owns the pypsa runtime), unlike the
duck-typed importer in tz_ps_pypsa.
"""

from __future__ import annotations

import math
from collections.abc import Iterable, Iterator, Mapping
from dataclasses import dataclass
from pathlib import Path
from typing import Any

import numpy as np
import pypsa
from pandas import DataFrame
from tz_ps_models import (
    SERIES_COLUMNS,
    ComponentKey,
    ComponentModel,
    ComponentType,
    ExtendedFloat,
    Framework,
    NetworkModel,
    Parameter,
    SeriesHandover,
)
from tz_ps_models.parameter import ValueKind
from tz_ps_ports import SeriesDestination

_TIMESTEP_INDEX = "timestep_index"


def export_pypsa_network(model: NetworkModel) -> pypsa.Network:
    """Build a pypsa.Network from the canonical NetworkModel (the inverse of import)."""
    network = pypsa.Network()
    network.name = model.name
    if model.timesteps:
        # Before the components: pypsa aligns a series input against the snapshots the
        # network holds when the component is added, and invents one when it has none.
        network.set_snapshots(list(model.timesteps))
    for component in model.components:
        # metadata is a dynamic attribute bag; pypsa.add types each field individually.
        network.add(component.component_type, component.name, **_inputs_of(component))
    return network


def _inputs_of(component: ComponentModel) -> dict[str, Any]:
    inputs: dict[str, Any] = dict(component.metadata)
    for parameter in component.parameters:
        inputs[parameter.attribute] = _exported(parameter)
    return inputs


def _exported(parameter: Parameter) -> Any:
    """One parameter in the form `pypsa.Network.add` reads it back as.

    A curve must go as a mapping. Sent as a list of its y values, pypsa reads it
    as a per-timestep series on a curve-capable attribute: it stores the numbers
    in the dynamic frame, `has_piecewise` stays False, and the solve answers on
    numbers that meant breakpoints.
    """
    match parameter.value_kind:
        case ValueKind.CONSTANT:
            return parameter.values[0]
        case ValueKind.SERIES:
            return list(parameter.values)
        case ValueKind.CURVE:
            return dict(zip(parameter.x_values, parameter.values, strict=True))
        case _:
            # Matched on the kind rather than defaulting to a series, so a kind
            # added later fails here instead of being silently mis-read.
            raise ValueError(f"no export for value kind {parameter.value_kind!r}")


def extract_results(
    model: NetworkModel, solved: pypsa.Network, destination: SeriesDestination
) -> SolvedValues:
    """Read back only what the solve produced, driven by the framework's output fields.

    The per-snapshot values never become Python objects: each solved frame goes to
    parquet at ``destination`` as pypsa holds it, and only the location comes back.
    """
    declared_types = _component_types_by_name(model)
    return SolvedValues(
        timesteps=tuple(str(snapshot) for snapshot in solved.snapshots),
        parameters={
            ComponentKey(name=component.name, component_type=component.component_type): outputs
            for component in model.components
            if (outputs := _whole_horizon_outputs(declared_types, solved, component))
        },
        series=_write_solved_series(declared_types, solved, destination),
    )


@dataclass(frozen=True)
class SolvedValues:
    timesteps: tuple[str, ...]
    parameters: Mapping[ComponentKey, tuple[Parameter, ...]]
    series: SeriesHandover | None = None


def _component_types_by_name(model: NetworkModel) -> Mapping[str, ComponentType]:
    framework = Framework.get(model.framework_name)
    return {
        name: framework.require_component_type(name)
        for name in {component.component_type for component in model.components}
    }


def _whole_horizon_outputs(
    declared_types: Mapping[str, ComponentType],
    solved: pypsa.Network,
    component: ComponentModel,
) -> tuple[Parameter, ...]:
    """About 7,500 of them for a large network, so they stay values."""
    static = solved.components[component.component_type].static
    if component.name not in static.index:
        return ()
    declared = declared_types[component.component_type]
    return tuple(
        Parameter(attribute=attribute, value_kind=ValueKind.CONSTANT, values=(value,))
        for attribute in outputs_among(declared, static.columns)
        if (value := _as_number(static.at[component.name, attribute])) is not None
    )


def outputs_among(component_type: ComponentType, attributes: Iterable[Any]) -> list[str]:
    """The framework decides what an output is; a solver reporting an extra column is
    not enough to make one."""
    return [str(each) for each in attributes if component_type.is_output_attribute(str(each))]


@dataclass(frozen=True)
class _SolvedFrame:
    """One solved output as pypsa holds it: a wide frame, snapshots down and one column
    per component."""

    component_type: str
    attribute: str
    frame: DataFrame

    def file_name(self) -> str:
        return f"{self.component_type}__{self.attribute}.parquet"


def _write_solved_series(
    declared_types: Mapping[str, ComponentType],
    solved: pypsa.Network,
    destination: SeriesDestination,
) -> SeriesHandover | None:
    frames = list(_solved_frames(declared_types, solved))
    if not frames:
        return None
    destination.location.mkdir(parents=True, exist_ok=True)
    with _connected(destination) as connection:
        for solved_frame in frames:
            _copy_frame(connection, solved_frame, destination.location / solved_frame.file_name())
    return SeriesHandover(location=destination.location)


def _solved_frames(
    declared_types: Mapping[str, ComponentType], solved: pypsa.Network
) -> Iterator[_SolvedFrame]:
    for name in sorted(declared_types):
        dynamic = solved.components[name].dynamic
        for attribute in outputs_among(declared_types[name], dynamic):
            frame = dynamic[attribute]
            if not frame.empty:
                yield _SolvedFrame(name, attribute, frame)


def _copy_frame(connection: Any, solved_frame: _SolvedFrame, destination: Path) -> None:
    """DuckDB reads the frame's numpy buffers where they are, so no solved number
    becomes a Python float. UNPIVOT does the wide-to-long turn in the engine."""
    connection.register("frame", _indexed(solved_frame.frame))
    connection.execute(
        f"COPY (SELECT {_projection_of(solved_frame)} FROM (UNPIVOT frame "
        f"ON COLUMNS(* EXCLUDE ({_TIMESTEP_INDEX})) INTO NAME name VALUE value)) "
        f"TO {_sql_literal(destination.as_posix())} (FORMAT PARQUET)"
    )
    connection.unregister("frame")


def _projection_of(solved_frame: _SolvedFrame) -> str:
    """Driven off ``SERIES_COLUMNS``, which is the contract the warehouse reads back on.
    Spelt out here, a column added or reordered there would leave this writer emitting
    the old shape, and parquet checks nothing at the handover.
    """
    expressions = {
        "component_type": _sql_literal(solved_frame.component_type),
        "component_name": "name",
        "attribute": _sql_literal(solved_frame.attribute),
        "timestep_index": _TIMESTEP_INDEX,
        "value": "value",
    }
    return ", ".join(f"{expressions[name]} AS {name}" for name in SERIES_COLUMNS)


def _sql_literal(value: object) -> str:
    """A single quote in a path would otherwise close the literal and leave the rest of
    the path as SQL."""
    return "'" + str(value).replace("'", "''") + "'"


def _indexed(frame: DataFrame) -> DataFrame:
    """The frame with its snapshot position as a column, because a pandas index is not
    one and the long table is positional against the network's timesteps.

    A shallow copy, so the solved numbers are not copied and pypsa's own frame does not
    grow a column. Do not reach for ``stack`` or a ``reset_index`` that mixes dtypes:
    both copy the frame and start building Python objects for the component names.
    """
    indexed = frame.copy(deep=False)
    indexed.insert(0, _TIMESTEP_INDEX, np.arange(len(frame), dtype=np.int32))
    return indexed


def _connected(destination: SeriesDestination) -> Any:
    import duckdb

    destination.temp_directory.mkdir(parents=True, exist_ok=True)
    connection = duckdb.connect()
    try:
        connection.execute(f"SET memory_limit={_sql_literal(f'{destination.memory_limit_bytes}B')}")
        connection.execute(
            f"SET temp_directory={_sql_literal(destination.temp_directory.as_posix())}"
        )
    except Exception:
        # The caller's `with` never engages if this raises, so nothing else would close it.
        connection.close()
        raise
    return connection


def _as_number(value: Any) -> ExtendedFloat | None:
    """None where the solved value is not a number at all: pypsa's static frame marks
    ``control`` an output and holds the word ``Slack`` in it, and a result parameter
    carries numbers."""
    scalar = value.item() if hasattr(value, "item") else value
    if isinstance(scalar, bool) or not isinstance(scalar, (int, float)):
        return None
    number = float(scalar)
    if math.isnan(number):
        return "NaN"
    if math.isinf(number):
        return "Infinity" if number > 0 else "-Infinity"
    return number
