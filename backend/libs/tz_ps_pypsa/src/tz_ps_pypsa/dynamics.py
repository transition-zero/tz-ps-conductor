"""The PyPSA dynamic (per-timestep) import pass.

A component group's ``dynamic`` attribute is a mapping ``{attribute: DataFrame}``
where each frame is indexed by the network timesteps and carries one column per
component that has a per-timestep series for that attribute. This pass walks
those frames and attaches a per-timestep series to every populated,
series-capable, input attribute, leaving static-only components untouched.

Pandas-only and pypsa-free: it works off duck-typed component groups and the
already-materialised component collection the static pass iterated, so it never
fetches a fresh (single-use) ``pypsa_network.components`` of its own.
"""

from __future__ import annotations

import logging
from typing import Any

import pandas as pd
from tz_ps_models import ComponentKey, NamedModel, NetworkModel
from tz_ps_models.framework import SeriesCapability, get_framework_or_fallback
from tz_ps_models.parameter import Parameter

from tz_ps_pypsa.parameters import model_class_or_none
from tz_ps_pypsa.statics import _get_name, _to_python_scalar

logger = logging.getLogger(__name__)


def _capability_by_type(framework_name: str) -> dict[str, SeriesCapability]:
    """Map each component type to what an attribute of it may carry.

    Read from the framework's ComponentTypes so an output attribute (e.g. a
    solved ``p``) is excluded up front: its column, if present, is skipped
    silently rather than rejected as non-series-capable. The generated model
    class comes along because a multi-port type's expanded attributes
    (``efficiency2``) are not in any declared list. Keyed on the normalised type
    name so the lookup matches ``resolve_series_fields`` (case-insensitive).
    """
    framework = get_framework_or_fallback(framework_name)
    return {
        NamedModel.normalise_name(ct.name, "component type"): SeriesCapability(
            declared=ct.series_fields, component_class=model_class_or_none(ct)
        )
        for ct in framework.component_types
    }


def _has_populated_series(components: Any) -> bool:
    """Whether any of a group's dynamic frames carries a populated column."""
    return any(not frame.columns.empty for frame in _dynamic_frames(components).values())


def _get_timesteps(pypsa_network: Any) -> Any:
    """The network's timesteps, or None if it models no time dimension.

    A real PyPSA network always has snapshots (defaulting to ``"now"``); a
    network object that exposes none carries no series, so the dynamics pass is
    a no-op rather than an error.
    """
    return getattr(pypsa_network, "snapshots", None)


def _dynamic_frames(components: Any) -> dict[str, pd.DataFrame]:
    dynamic = getattr(components, "dynamic", None)
    return dynamic if isinstance(dynamic, dict) else {}


def _attach_series(
    base_model: NetworkModel,
    component_type: str,
    attribute: str,
    frame: pd.DataFrame,
    timesteps: Any,
) -> None:
    """Attach one Parameter per populated column of a single dynamic frame.

    An attribute whose frame has no columns has no series for any component, so
    it is skipped. A frame whose index does not match the network timesteps is
    misaligned and rejected; the values could not be trusted against a timestep.
    """
    if frame.columns.empty:
        return
    if not frame.index.equals(timesteps):
        raise ValueError(
            f"dynamic data for {component_type!r}.{attribute!r} is misaligned "
            "with the network timesteps"
        )
    for component_name in frame.columns:
        values = tuple(_to_python_scalar(value) for value in frame[component_name])
        component = base_model.get(
            ComponentKey(name=str(component_name), component_type=component_type)
        )
        if component is None:
            raise ValueError(
                f"no component {str(component_name)!r} of type {component_type!r} "
                "to attach a series to"
            )
        # Capability was already resolved framework-first (the attribute is in the
        # type's ``capable`` set), so the component need not re-check it locally -
        # which would fail for a generic component of a case-variant type.
        component.set_parameter(
            Parameter(attribute=attribute, values=values), check_capability=False
        )


def import_dynamics(base_model: NetworkModel, pypsa_network: Any, network_components: Any) -> None:
    """Import per-timestep series from a PyPSA network into ``base_model``.

    The timesteps are recorded first (canonicalised, and a MultiIndex rejected),
    then each component group's dynamic frames are attached. ``network_components``
    is the materialised collection the static pass already built; this pass reuses
    it and must not iterate a fresh ``pypsa_network.components``.
    """
    timesteps = _get_timesteps(pypsa_network)
    if timesteps is None:
        return
    base_model.timesteps = timesteps

    capability_by_type = _capability_by_type(base_model.framework_name)
    for components in network_components:
        if getattr(components, "empty", False):
            continue
        component_type = _get_name(components, "PyPSA.Components", "name")
        normalised = NamedModel.normalise_name(component_type, "component type")
        if normalised not in capability_by_type:
            # A type the registry doesn't know (e.g. runtime PyPSA newer than the
            # pinned registry): statics imports it as a generic component, but we
            # have no capability metadata to attach its series with. Warn rather
            # than drop it silently.
            if _has_populated_series(components):
                logger.warning(
                    "component type %r is not in the %r registry; its per-timestep "
                    "series were not imported",
                    component_type,
                    base_model.framework_name,
                )
            continue
        capability = capability_by_type[normalised]
        for attribute, frame in _dynamic_frames(components).items():
            if not capability.includes(attribute):
                continue
            _attach_series(base_model, component_type, attribute, frame, timesteps)
