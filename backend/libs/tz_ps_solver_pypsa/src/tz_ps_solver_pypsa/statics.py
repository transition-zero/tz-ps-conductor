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
from pypsa.components import Components
from tz_ps_models import (
    ComponentKey,
    ComponentModel,
    ComponentType,
    ExtendedFloat,
    Framework,
    NetworkModel,
    Parameter,
    SolvedSeriesSet,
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
    """A component's scalars, plus each series it holds as a list beside them.

    A series at coordinates is left out: it names a slice no pypsa attribute has, and
    passing it would reach pypsa as an attribute nothing declares.
    """
    inputs: dict[str, Any] = dict(component.metadata)
    for parameter in component.parameters:
        if parameter.has_coordinates:
            continue
        if parameter.value_kind is ValueKind.CONSTANT:
            inputs[parameter.attribute] = parameter.values[0]
        else:
            inputs[parameter.attribute] = list(parameter.values)
    return inputs


def extract_results(
    model: NetworkModel, solved: pypsa.Network, destination: SeriesDestination
) -> SolvedValues:
    """Read back only what the solve produced, driven by the framework's output fields.

    Nothing from the input is copied: a component's own metadata is what the caller
    already holds, and copying it would make an input and an output indistinguishable
    once stored.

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
    """The result parameters of one solve, the axis they are indexed by, and where the
    per-snapshot values were written."""

    timesteps: tuple[str, ...]
    parameters: Mapping[ComponentKey, tuple[Parameter, ...]]
    series: SolvedSeriesSet | None = None


def _component_types_by_name(model: NetworkModel) -> Mapping[str, ComponentType]:
    """Resolved per component type, not per component: what one Generator declares as an
    output is what every other Generator declares."""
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
    """One component's values covering every snapshot, such as the capacity an
    expansion chose. About 7,500 of them for a large network, so they stay values."""
    reader = _OutputReader(
        frames=solved.components[component.component_type],
        component_type=declared_types[component.component_type],
        name=component.name,
    )
    return tuple(reader.whole_horizon())


@dataclass(frozen=True)
class _OutputReader:
    """One component's frames in a solved network, and what counts as its output."""

    frames: Components
    component_type: ComponentType
    name: str

    def whole_horizon(self) -> Iterator[Parameter]:
        """The values covering every snapshot, such as the capacity an expansion chose."""
        static = self.frames.static
        if self.name not in static.index:
            return
        for attribute in outputs_among(self.component_type, static.columns):
            value = _as_number(static.at[self.name, attribute])
            if value is not None:
                yield Parameter(attribute=attribute, value_kind=ValueKind.CONSTANT, values=(value,))


def outputs_among(component_type: ComponentType, attributes: Iterable[Any]) -> list[str]:
    """The framework decides what an output is; a solver reporting an extra column is
    not enough to make one."""
    return [str(each) for each in attributes if component_type.names_an_output(str(each))]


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
) -> SolvedSeriesSet | None:
    """Every solved per-snapshot frame as parquet, one file per component type and
    attribute. None when the solve produced no per-snapshot value at all."""
    frames = list(_solved_frames(declared_types, solved))
    if not frames:
        return None
    destination.location.mkdir(parents=True, exist_ok=True)
    with _connected(destination) as connection:
        for solved_frame in frames:
            _copy_frame(connection, solved_frame, destination.location / solved_frame.file_name())
    return SolvedSeriesSet(location=destination.location)


def _solved_frames(
    declared_types: Mapping[str, ComponentType], solved: pypsa.Network
) -> Iterator[_SolvedFrame]:
    """A component type's dynamic frames hold its inputs as well as its outputs, so the
    framework is asked which is which."""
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
        f"COPY (SELECT '{solved_frame.component_type}' AS component_type, "
        "name AS component_name, "
        f"'{solved_frame.attribute}' AS attribute, '' AS coordinates, "
        f"{_TIMESTEP_INDEX}, value FROM (UNPIVOT frame "
        f"ON COLUMNS(* EXCLUDE ({_TIMESTEP_INDEX})) INTO NAME name VALUE value)) "
        f"TO '{destination.as_posix()}' (FORMAT PARQUET)"
    )
    connection.unregister("frame")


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
    """Left alone, DuckDB may take about 80% of the machine's memory; with a limit and
    nowhere to spill, a query that exceeds it fails instead of slowing down."""
    import duckdb

    destination.temp_directory.mkdir(parents=True, exist_ok=True)
    connection = duckdb.connect()
    connection.execute(f"SET memory_limit='{destination.memory_limit_bytes}B'")
    connection.execute(f"SET temp_directory='{destination.temp_directory.as_posix()}'")
    return connection


def _as_number(value: Any) -> ExtendedFloat | None:
    """Coerce a numpy scalar to a native float; non-finite floats become sentinels.

    None where the solved value is not a number at all: pypsa's static frame marks
    ``control`` an output and holds the word ``Slack`` in it, and a result parameter
    carries numbers.
    """
    scalar = value.item() if hasattr(value, "item") else value
    if isinstance(scalar, bool) or not isinstance(scalar, (int, float)):
        return None
    number = float(scalar)
    if math.isnan(number):
        return "NaN"
    if math.isinf(number):
        return "Infinity" if number > 0 else "-Infinity"
    return number
