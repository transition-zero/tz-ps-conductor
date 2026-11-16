from __future__ import annotations

from typing import Any

import pypsa
from tz_ps_models import ComponentModel, NetworkModel, Parameter
from tz_ps_models.parameter import ValueKind


class UnexportableValueKindError(ValueError):
    def __init__(self, value_kind: object) -> None:
        super().__init__(f"no export for value kind {value_kind!r}")


def build_pypsa_network(model: NetworkModel) -> pypsa.Network:
    """Build a pypsa.Network from the canonical NetworkModel (the inverse of import)."""
    network = pypsa.Network()
    network.name = model.name
    if model.timesteps:
        # Before the components: pypsa aligns a series input against the snapshots the
        # network holds when the component is added, and invents one when it has none.
        network.set_snapshots(list(model.timesteps))
    model.validate_snapshot_weightings()
    # The model holds only the weightings that are not 1, and PyPSA starts each at 1.
    for name, values in model.snapshot_weightings.items():
        network.snapshot_weightings[name] = list(values)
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
            return float(parameter.values[0])
        case ValueKind.SERIES:
            return parameter.values
        case ValueKind.CURVE:
            return dict(zip(parameter.x_values.tolist(), parameter.values.tolist(), strict=True))
        case _:
            # Matched on the kind rather than defaulting to a series, so a kind
            # added later fails here instead of being silently mis-read.
            raise UnexportableValueKindError(parameter.value_kind)
