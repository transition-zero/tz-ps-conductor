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
import re
from dataclasses import dataclass
from typing import Any

import pandas as pd
from pydantic import ValidationError
from tz_ps_models import ComponentKey, NamedModel, NetworkFileWarning, NetworkModel
from tz_ps_models.framework import get_framework_or_fallback
from tz_ps_models.parameter import Parameter

from tz_ps_pypsa.invalid_values import log_series_left_out
from tz_ps_pypsa.registry import NON_FINITE, read_registry_version
from tz_ps_pypsa.statics import _as_python_scalar, _get_name, _has_no_name

logger = logging.getLogger(__name__)


def _build_series_fields_by_type(framework_name: str) -> dict[str, frozenset[str]]:
    """Map each component type to its series-capable *input* attributes.

    Read from the framework's ComponentTypes so an output attribute (e.g. a
    solved ``p``) is excluded up front: its column, if present, is skipped
    silently rather than rejected as non-series-capable. Keyed on the normalised
    type name so the lookup matches ``get_series_fields`` (case-insensitive).
    """
    framework = get_framework_or_fallback(framework_name)
    return {
        NamedModel.normalise_name(component_type.name, "component type"): (
            component_type.series_fields
        )
        for component_type in framework.component_types
    }


def _build_declared_by_type(framework_name: str) -> dict[str, _Declaration]:
    """What each type declares, outputs included.

    Read alongside the series-capable inputs because the two answer different
    questions. An attribute that is declared but not series-capable is an output,
    excluded on purpose - a solved ``p`` must not import. One that is declared
    nowhere is a column a fork or a newer version added, and dropping it loses data
    nothing else records.

    A multi-port component's solved flows are the reason the pattern is here too:
    ``p2`` on a three-port link is an output that ``parameter_types`` cannot name,
    so asking the names alone reads it as a column somebody added.
    """
    framework = get_framework_or_fallback(framework_name)
    return {
        NamedModel.normalise_name(component_type.name, "component type"): _Declaration(
            names=frozenset(
                parameter_type.name for parameter_type in component_type.parameter_types
            ),
            expanded_output=(
                re.compile(component_type.expanded_output_pattern)
                if component_type.expanded_output_pattern
                else None
            ),
        )
        for component_type in framework.component_types
    }


def _has_populated_series(components: Any) -> bool:
    """Whether any of a group's dynamic frames carries a populated column."""
    return any(not frame.columns.empty for frame in _build_dynamic_frames(components).values())


def _find_timesteps(pypsa_network: Any) -> Any:
    """The network's timesteps, or None if it models no time dimension.

    A real PyPSA network always has snapshots (defaulting to ``"now"``); a
    network object that exposes none carries no series, so the dynamics pass is
    a no-op rather than an error.
    """
    return getattr(pypsa_network, "snapshots", None)


def _build_dynamic_frames(components: Any) -> dict[str, pd.DataFrame]:
    dynamic = getattr(components, "dynamic", None)
    return dynamic if isinstance(dynamic, dict) else {}


@dataclass(frozen=True)
class _Declaration:
    """What a component type says about its attributes, by name and by pattern."""

    names: frozenset[str]
    expanded_output: re.Pattern[str] | None

    def has_attribute(self, attribute: str) -> bool:
        if attribute in self.names:
            return True
        return self.expanded_output is not None and bool(self.expanded_output.match(attribute))


def _can_still_import(
    base_model: NetworkModel, component_type: str, attribute: str, declared: _Declaration
) -> bool:
    """Whether an attribute outside the type's series-capable set should still import.

    Two reasons it can be outside that set and still belong. A multi-port component
    expands a port attribute per network instance - ``efficiency2`` is capable exactly
    when ``efficiency`` is - and no fixed set can name it, so the component is asked.
    Otherwise, an attribute the framework declares nowhere is a column a fork added,
    and carrying it is the only way it survives.

    An attribute that *is* declared and is not series-capable is an output, left out
    on purpose.
    """
    if _can_hold_series(base_model, component_type, attribute):
        return True
    return not declared.has_attribute(attribute)


def _can_hold_series(base_model: NetworkModel, component_type: str, attribute: str) -> bool:
    """Ask any component of this type whether the attribute may carry a series.

    Asked of a component rather than the type: the answer for an expanded port
    attribute depends on the instance, which is why ``can_hold_series`` is a hook on
    the component at all.
    """
    for component in base_model.list_components(component_type):
        return bool(type(component).can_hold_series(attribute))
    return False


def _holds_only_numbers(values: tuple[Any, ...]) -> bool:
    """Whether one component's series is entirely values a parameter can carry.

    Judged per component, never per frame: a frame holds one column per component, so
    what one of them carries says nothing about the others - and judging the frame
    made one component's text discard every other component's numbers.

    Booleans are excluded deliberately: ``bool`` is a subclass of ``int``, so a
    parameter would take one and store 1.0.
    """
    for value in values:
        if isinstance(value, bool) or not isinstance(value, (int, float, str)):
            return False
        if isinstance(value, str) and value not in NON_FINITE:
            return False
    return True


def _set_series(
    base_model: NetworkModel,
    component_type: str,
    attribute: str,
    frame: pd.DataFrame,
    timesteps: Any,
    undeclared: bool = False,
) -> None:
    """Set one Parameter per populated column of a single dynamic frame.

    An attribute whose frame has no columns has no series for any component, so
    it is skipped. A frame whose index does not match the network timesteps is
    misaligned and rejected; the values could not be trusted against a timestep.

    ``undeclared`` marks an attribute the registry says nothing about, whose values
    are therefore of no known type. Such a column is checked before it is attached,
    because a parameter holds numbers and anything else would either fail the whole
    import or arrive changed. A declared attribute is typed by the registry already.
    """
    if frame.columns.empty:
        return
    if not frame.index.equals(timesteps):
        raise ValueError(
            f"dynamic data for {component_type!r}.{attribute!r} is misaligned "
            "with the network timesteps"
        )
    for component_name in frame.columns:
        if _has_no_name(component_name):
            # The static pass skips a row with no name, so its column here has no
            # component to attach to. Expected, and already reported there.
            continue
        values = tuple(_as_python_scalar(value) for value in frame[component_name])
        if undeclared and not _holds_only_numbers(values):
            logger.warning(
                "%r on %s %r is not numeric, so this undeclared series was not imported",
                attribute,
                component_type,
                str(component_name),
                extra=NetworkFileWarning.build_log_extra(
                    component_type, str(component_name), attribute
                ),
            )
            continue
        component = base_model.find_component(
            ComponentKey(name=str(component_name), component_type=component_type)
        )
        if component is None:
            raise ValueError(
                f"no component {str(component_name)!r} of type {component_type!r} "
                "to attach a series to"
            )
        try:
            parameter = Parameter(attribute=attribute, values=values)
        except ValidationError as refused:
            log_series_left_out(
                component_type, str(component_name), attribute, values, timesteps, refused
            )
            continue
        # The capability question is already settled by the time a series gets here,
        # and not always by the attribute being declared series-capable: an undeclared
        # column is carried deliberately, so it is not in any ``capable`` set. Letting
        # the component check again would reject exactly those, and would also fail for
        # a generic component of a case-variant type.
        component.set_parameter(parameter, check_capability=False)


def import_dynamics(base_model: NetworkModel, pypsa_network: Any, network_components: Any) -> None:
    """Import per-timestep series from a PyPSA network into ``base_model``.

    The timesteps are recorded first (canonicalised, and a MultiIndex rejected),
    then each component group's dynamic frames are attached. ``network_components``
    is the materialised collection the static pass already built; this pass reuses
    it and must not iterate a fresh ``pypsa_network.components``.
    """
    timesteps = _find_timesteps(pypsa_network)
    if timesteps is None:
        return
    base_model.timesteps = timesteps

    series_fields = _build_series_fields_by_type(base_model.framework_name)
    declared_fields = _build_declared_by_type(base_model.framework_name)
    for components in network_components:
        if getattr(components, "empty", False):
            continue
        component_type = _get_name(components, "PyPSA.Components", "name")
        normalised = NamedModel.normalise_name(component_type, "component type")
        if normalised not in series_fields:
            # A type the registry doesn't know (e.g. runtime PyPSA newer than the
            # pinned registry): statics imports it as a generic component, but we
            # have no capability metadata to attach its series with. Warn rather
            # than drop it silently.
            if _has_populated_series(components):
                logger.warning(
                    "component type %r is not in the %r registry, generated from pypsa "
                    "%s; its per-timestep series were not imported",
                    component_type,
                    base_model.framework_name,
                    read_registry_version(),
                    extra=NetworkFileWarning.build_log_extra(component_type),
                )
            continue
        capable = series_fields[normalised]
        declared = declared_fields.get(normalised, _Declaration(frozenset(), None))
        for attribute, frame in _build_dynamic_frames(components).items():
            undeclared = attribute not in capable
            if undeclared and not _can_still_import(
                base_model, component_type, attribute, declared
            ):
                continue
            _set_series(base_model, component_type, attribute, frame, timesteps, undeclared)
