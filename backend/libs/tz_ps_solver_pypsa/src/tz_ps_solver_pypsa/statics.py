"""NetworkModel <-> pypsa.Network conversion: build the problem, read the solution back.

Typed against the real pypsa API (this package owns the pypsa runtime), unlike the
duck-typed importer in tz_ps_pypsa.
"""

from __future__ import annotations

import math
from collections.abc import Mapping
from dataclasses import dataclass
from typing import Any

import pypsa
from tz_ps_models import (
    ComponentKey,
    ComponentModel,
    ExtendedFloat,
    Framework,
    NetworkModel,
    Parameter,
)


def export_pypsa_network(model: NetworkModel) -> pypsa.Network:
    """Build a pypsa.Network from the canonical NetworkModel (the inverse of import)."""
    _reject_time_varying(model)
    network = pypsa.Network()
    network.name = model.name
    for component in model.components:
        # metadata is a dynamic attribute bag; pypsa.add types each field individually.
        network.add(component.component_type, component.name, **component.metadata)  # type: ignore[arg-type]
    return network


def _reject_time_varying(model: NetworkModel) -> None:
    """Refuse a network this solver cannot yet represent, rather than solving it wrong.

    The export builds a single-snapshot static problem: it emits only each
    component's static metadata (per-timestep series are deliberately not part of
    that), and the solution reader handles exactly one snapshot. So a network that
    carries per-timestep series or more than one timestep would silently collapse
    to a static single-period solve and return a wrong result. Fail loudly until
    a time-resolved solve is implemented.
    """
    if model.parameters:
        raise ValueError("solving a network with per-timestep series is not yet supported")
    if len(model.timesteps) > 1:
        raise ValueError("solving a network with multiple timesteps is not yet supported")


def extract_results(model: NetworkModel, solved: pypsa.Network) -> SolvedValues:
    """Read back only what the solve produced, driven by the framework's output fields.

    Nothing from the input is copied: a component's own metadata is what the caller
    already holds, and copying it would make an input and an output indistinguishable
    once stored.
    """
    snapshot = _single_snapshot(solved)
    # The label the solved values are indexed by. A network built without timesteps is
    # solved against the one pypsa invents, so reading it back off the input model would
    # leave the outputs with no axis to align to.
    return SolvedValues(
        timesteps=(str(snapshot),),
        parameters={
            ComponentKey(name=component.name, component_type=component.component_type): outputs
            for component in model.components
            if (outputs := _solved_outputs(model, solved, component, snapshot))
        },
    )


@dataclass(frozen=True)
class SolvedValues:
    """The result parameters of one solve and the axis they are indexed by."""

    timesteps: tuple[str, ...]
    parameters: Mapping[ComponentKey, tuple[Parameter, ...]]


def _single_snapshot(solved: pypsa.Network) -> Any:
    snapshots = solved.snapshots
    if len(snapshots) != 1:
        raise ValueError(f"solution extraction supports a single snapshot, got {len(snapshots)}")
    return snapshots[0]


def _solved_outputs(
    model: NetworkModel, solved: pypsa.Network, component: ComponentModel, snapshot: Any
) -> tuple[Parameter, ...]:
    """One component's solved values, one Parameter per output field pypsa reported."""
    dynamic = solved.components[component.component_type].dynamic
    return tuple(
        Parameter(attribute=attribute, values=(_to_value(dynamic[attribute].at[snapshot, name]),))
        for attribute in _output_fields(model, component)
        if attribute in dynamic and (name := component.name) in dynamic[attribute].columns
    )


def _output_fields(model: NetworkModel, component: ComponentModel) -> list[str]:
    """The framework decides what an output is; a solver reporting an extra column is
    not enough to make one."""
    framework = Framework.get(model.framework_name)
    return [
        each.name
        for each in framework.parameters_by_type(component.component_type)
        if each.is_output_field
    ]


def _to_value(value: Any) -> ExtendedFloat:
    """Coerce a numpy scalar to a native float; non-finite floats become sentinels."""
    scalar = float(value.item() if hasattr(value, "item") else value)
    if math.isnan(scalar):
        return "NaN"
    if math.isinf(scalar):
        return "Infinity" if scalar > 0 else "-Infinity"
    return scalar
