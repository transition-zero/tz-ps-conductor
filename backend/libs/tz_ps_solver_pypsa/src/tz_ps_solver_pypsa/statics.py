"""NetworkModel <-> pypsa.Network conversion: build the problem, read the solution back.

Typed against the real pypsa API (this package owns the pypsa runtime), unlike the
duck-typed importer in tz_ps_pypsa.
"""

from __future__ import annotations

import math
from collections.abc import Iterable, Iterator, Mapping
from dataclasses import dataclass
from typing import Any

import pypsa
from pandas import DataFrame
from tz_ps_models import (
    OBJECTIVE,
    SOLVE_TIME,
    ComponentModel,
    ComponentType,
    ExtendedFloat,
    Framework,
    NetworkModel,
    NetworkStatus,
    Parameter,
)
from tz_ps_models.parameter import ValueKind


def build_pypsa_network(model: NetworkModel) -> pypsa.Network:
    """Build a pypsa.Network from the canonical NetworkModel (the inverse of import)."""
    network = pypsa.Network()
    network.name = model.name
    if model.timesteps:
        # Before the components: pypsa aligns a series input against the snapshots the
        # network holds when the component is added, and invents one when it has none.
        network.set_snapshots(list(model.timesteps))
    for component in model.components:
        # metadata is a dynamic attribute bag; pypsa.add types each field individually.
        network.add(component.component_type, component.name, **_build_pypsa_arguments(component))
    return network


def _build_pypsa_arguments(component: ComponentModel) -> dict[str, Any]:
    inputs: dict[str, Any] = dict(component.metadata)
    for parameter in component.parameters:
        inputs[parameter.attribute] = _build_pypsa_value(parameter)
    return inputs


def _build_pypsa_value(parameter: Parameter) -> Any:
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


@dataclass(frozen=True)
class SolveMeasurements:
    objective: float
    seconds: float


@dataclass(frozen=True)
class SolvedNetwork:
    document: dict[str, Any]
    frames: tuple[SolvedFrame, ...]


def build_solved_network(
    model: NetworkModel, solved: pypsa.Network, outcome: SolveMeasurements
) -> SolvedNetwork:
    """Read back only what the solve produced, driven by the framework's output fields."""
    declared_types = _build_component_types_by_name(model)
    return SolvedNetwork(
        document=_build_output_document(model, solved, declared_types, outcome),
        frames=tuple(_build_solved_frames(declared_types, solved)),
    )


def _build_output_document(
    model: NetworkModel,
    solved: pypsa.Network,
    declared_types: Mapping[str, ComponentType],
    outcome: SolveMeasurements,
) -> dict[str, Any]:
    return {
        "framework_name": model.framework_name,
        "status": NetworkStatus.SUCCEEDED.value,
        "metadata": {OBJECTIVE: outcome.objective, SOLVE_TIME: outcome.seconds},
        "timesteps": [str(snapshot) for snapshot in solved.snapshots],
        "parameters": _build_static_parameters(model, solved, declared_types),
    }


def _build_static_parameters(
    model: NetworkModel,
    solved: pypsa.Network,
    declared_types: Mapping[str, ComponentType],
) -> list[dict[str, Any]]:
    """The statics alone. The warehouse discovers each solved series from the parquet
    object itself, and drops any document entry naming the same series."""
    return [
        {
            "component_type": component.component_type,
            "component_name": component.name,
            **parameter.model_dump(),
        }
        for component in model.components
        for parameter in _build_whole_horizon_outputs(declared_types, solved, component)
    ]


def _build_component_types_by_name(model: NetworkModel) -> Mapping[str, ComponentType]:
    framework = Framework.get(model.framework_name)
    return {
        name: framework.get_component_type(name)
        for name in {component.component_type for component in model.components}
    }


def _build_whole_horizon_outputs(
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
        for attribute in list_output_attributes(declared, static.columns)
        if (value := _as_number(static.at[component.name, attribute])) is not None
    )


def list_output_attributes(component_type: ComponentType, attributes: Iterable[Any]) -> list[str]:
    """The framework decides what an output is; a solver reporting an extra column is
    not enough to make one."""
    return [
        str(attribute)
        for attribute in attributes
        if component_type.is_output_attribute(str(attribute))
    ]


@dataclass(frozen=True)
class SolvedFrame:
    """One solved output as pypsa holds it: a wide frame, snapshots down and one column
    per component."""

    component_type: str
    attribute: str
    frame: DataFrame


def _build_solved_frames(
    declared_types: Mapping[str, ComponentType], solved: pypsa.Network
) -> Iterator[SolvedFrame]:
    for name in sorted(declared_types):
        dynamic = solved.components[name].dynamic
        for attribute in list_output_attributes(declared_types[name], dynamic):
            frame = dynamic[attribute]
            if not frame.empty:
                yield SolvedFrame(name, attribute, frame)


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
