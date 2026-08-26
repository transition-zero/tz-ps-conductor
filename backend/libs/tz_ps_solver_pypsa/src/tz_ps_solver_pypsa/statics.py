"""NetworkModel <-> pypsa.Network conversion: build the problem, read the solution back.

Typed against the real pypsa API (this package owns the pypsa runtime), unlike the
duck-typed importer in tz_ps_pypsa.
"""

from __future__ import annotations

import math
from typing import Any

import pypsa
from pypsa.components import Components
from tz_ps_models import ComponentModel, NetworkModel
from tz_ps_models.component import MetadataValue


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


def extract_solution(model: NetworkModel, solved: pypsa.Network) -> NetworkModel:
    """Fold the solved single-snapshot outputs onto the input model's components."""
    snapshot = _single_snapshot(solved)
    result = NetworkModel(
        name=model.name,
        framework_name=model.framework_name,
        # The labels the solved values are indexed by. A network built without timesteps
        # is solved against the one pypsa invents, so reading them back off the input
        # model would leave the outputs with no axis to align to.
        timesteps=(str(snapshot),),
    )
    for component in model.components:
        outputs = _solved_outputs(solved, component.component_type, component.name, snapshot)
        # `unmapped` is passed on its own because `metadata` deliberately excludes it,
        # so a solved component would otherwise lose whatever the import carried there.
        attributes: dict[str, Any] = {**component.metadata, **outputs}
        result.add_or_replace(
            ComponentModel(
                component_type=component.component_type,
                name=component.name,
                unmapped=dict(component.unmapped),
                **attributes,
            )
        )
    return result


def _single_snapshot(solved: pypsa.Network) -> Any:
    snapshots = solved.snapshots
    if len(snapshots) != 1:
        raise ValueError(f"solution extraction supports a single snapshot, got {len(snapshots)}")
    return snapshots[0]


def _solved_outputs(
    solved: pypsa.Network, component_type: str, name: str, snapshot: Any
) -> dict[str, MetadataValue]:
    components = solved.components[component_type]
    return {
        **_static_outputs(components, name),
        **_dynamic_outputs(components, name, snapshot),
    }


def _dynamic_outputs(components: Components, name: str, snapshot: Any) -> dict[str, MetadataValue]:
    """One component's solved per-snapshot values (its dispatch, prices, flows)."""
    return {
        attribute: _to_scalar(frame.at[snapshot, name])
        for attribute, frame in components.dynamic.items()
        if name in frame.columns
    }


def _static_outputs(components: Components, name: str) -> dict[str, MetadataValue]:
    """One component's solved whole-horizon values, such as p_nom_opt."""
    static = components.static
    return {
        attribute: _to_scalar(static.at[name, attribute])
        for attribute in _output_attributes(components)
        if attribute in static.columns and name in static.index
    }


def _output_attributes(components: Components) -> list[str]:
    """Only what pypsa marks Output, or the static frame's inputs would overwrite the
    metadata the caller supplied with pypsa's normalised spelling of it."""
    defaults = components.defaults
    return [str(attribute) for attribute in defaults.index[defaults["status"] == "Output"]]


def _to_scalar(value: Any) -> MetadataValue:
    """Coerce a numpy scalar to a native scalar; non-finite floats become sentinels."""
    scalar = value.item() if hasattr(value, "item") else value
    if isinstance(scalar, float):
        if math.isnan(scalar):
            return "NaN"
        if math.isinf(scalar):
            return "Infinity" if scalar > 0 else "-Infinity"
    return scalar  # type: ignore[no-any-return]
