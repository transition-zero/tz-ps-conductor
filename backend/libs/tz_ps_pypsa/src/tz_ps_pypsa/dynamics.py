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
from collections.abc import Mapping
from dataclasses import dataclass
from typing import Any

import pandas as pd
from pandas.api.types import infer_dtype, is_any_real_numeric_dtype, is_bool_dtype
from pydantic import ValidationError
from tz_ps_models import (
    ComponentKey,
    ComponentType,
    NamedModel,
    NetworkFileWarning,
    NetworkModel,
)
from tz_ps_models.framework import get_framework_or_fallback
from tz_ps_models.network_import import (
    IMPORT_WORDS_BEYOND_THE_CAP,
    KeptProblems,
    PassOutcome,
    build_misaligned_series_problem,
    build_missing_component_problem,
)
from tz_ps_models.parameter import Parameter, SeriesSupport

from tz_ps_pypsa.conductor_meta import find_conductor_meta
from tz_ps_pypsa.invalid_values import log_series_left_out
from tz_ps_pypsa.registry import NON_FINITE, read_registry_version
from tz_ps_pypsa.statics import _get_name, _has_no_name

logger = logging.getLogger(__name__)

# What pandas reports for a column of Python numbers that holds no boolean.
_NUMBER_KINDS = frozenset({"floating", "integer", "mixed-integer-float"})
# Where tz_ps_files_pypsa.pypsa_network writes that a network has no timesteps.
_HAS_TIMESTEPS = "has_timesteps"
# The snapshot pypsa gives a network that names none.
_DEFAULT_SNAPSHOT = "now"

RESULTS_LOCATION = "results"


def _build_series_fields_by_type(framework_name: str) -> dict[str, frozenset[str]]:
    """Map each component type to its series-capable *input* attributes.

    Read from the framework's ComponentTypes so an output attribute (e.g. a
    solved ``p``) is excluded up front: ``results.py`` attaches that column, so this
    pass skips it rather than rejecting it as non-series-capable. Keyed on the
    normalised type name so the lookup matches ``get_series_fields``
    (case-insensitive).
    """
    framework = get_framework_or_fallback(framework_name)
    return {
        NamedModel.normalise_name(component_type.name, "component type"): (
            component_type.series_fields
        )
        for component_type in framework.component_types
    }


def _build_declared_by_type(framework_name: str) -> dict[str, ComponentType]:
    """What each type declares, outputs and port families included.

    Read alongside the series-capable inputs because the two answer different
    questions. An attribute that is declared but not series-capable is an output,
    which ``results.py`` reads instead, so a solved ``p`` must not import as an
    input. One that is declared nowhere is a column a fork or a newer version added,
    and dropping it loses data nothing else records.
    """
    framework = get_framework_or_fallback(framework_name)
    return {
        NamedModel.normalise_name(component_type.name, "component type"): component_type
        for component_type in framework.component_types
    }


def _has_populated_series(components: Any) -> bool:
    """Whether any of a group's dynamic frames carries a populated column."""
    return any(not frame.columns.empty for frame in _build_dynamic_frames(components).values())


def find_timesteps(pypsa_network: Any) -> Any:
    """The network's timesteps, or None if it models no time dimension.

    A real PyPSA network always has snapshots (defaulting to ``"now"``); a
    network object that exposes none carries no series, so the dynamics pass is
    a no-op rather than an error. A single snapshot ``"now"`` under
    ``meta["conductor"]["has_timesteps"]`` false is the default that a network
    without timesteps keeps.
    """
    snapshots = getattr(pypsa_network, "snapshots", None)
    if (
        snapshots is not None
        and len(snapshots) == 1
        # PyPSA keeps meta when it saves, so the marker outlives an edit that sets a real
        # snapshot. Only the default label means the file still has no timesteps.
        and str(snapshots[0]) == _DEFAULT_SNAPSHOT
        and _is_marked_without_timesteps(pypsa_network)
    ):
        return None
    return snapshots


def _is_marked_without_timesteps(pypsa_network: Any) -> bool:
    meta = getattr(pypsa_network, "meta", None)
    found = find_conductor_meta(meta)
    return (
        found is not None
        and isinstance(found[1], Mapping)
        and found[1].get(_HAS_TIMESTEPS) is False
    )


def _build_dynamic_frames(components: Any) -> dict[str, pd.DataFrame]:
    dynamic = getattr(components, "dynamic", None)
    return dynamic if isinstance(dynamic, dict) else {}


def _can_still_import(declared: ComponentType, attribute: str) -> bool:
    """Whether an attribute outside the type's series-capable set should still import.

    Two reasons it can be outside that set and still belong. A port family member
    answers as its base, so ``efficiency2`` imports exactly when ``efficiency`` may vary,
    even on a link stored as a generic component. An attribute the framework declares
    nowhere is a column a fork added, and carrying it is the only way it survives.

    An attribute that *is* declared, directly or as a port family member, and is not
    series-capable is left out on purpose: an output such as ``p2``, which
    ``results.py`` attaches, or a constant such as ``bus2``.
    """
    found = declared.find_parameter_type(attribute)
    if found is None:
        return True
    return found.series_support is not SeriesSupport.NONE and not found.is_output_field


def _holds_only_numbers(column: pd.Series) -> bool:
    """Whether one component's series is entirely values a parameter can carry.

    Judged per component, never per frame: a frame holds one column per component, so
    what one of them carries says nothing about the others - and judging the frame
    made one component's text discard every other component's numbers.

    Booleans are excluded deliberately: ``bool`` is a subclass of ``int``, so a
    parameter would take one and store 1.0.
    """
    if is_bool_dtype(column.dtype):
        return False
    if is_any_real_numeric_dtype(column.dtype):
        return True
    others = column[~column.isin(NON_FINITE)]
    return others.empty or infer_dtype(others, skipna=False) in _NUMBER_KINDS


def _build_file_names(components: Any) -> frozenset[str]:
    """Every row the file holds for this type, whatever the component pass did with it."""
    index = getattr(getattr(components, "static", None), "index", None)
    return frozenset() if index is None else frozenset(str(name) for name in index)


@dataclass(frozen=True)
class _SeriesTarget:
    """Where the series pass writes, and the rows the file holds for the type it is
    writing.

    A column naming a row the file holds has no component only because the component pass
    refused that row or left it out, and either way said so already. A column naming no
    row of the file is the file's own fault, and answers a problem.
    """

    base_model: NetworkModel
    timesteps: Any
    file_names: frozenset[str] = frozenset()


def _set_series(
    target: _SeriesTarget,
    component_type: str,
    attribute: str,
    frame: pd.DataFrame,
    undeclared: bool = False,
) -> PassOutcome:
    """Set one Parameter per populated column of a single dynamic frame, and answer the
    problem of a frame it could not read.

    An attribute whose frame has no columns has no series for any component, so
    it is skipped. A frame whose index does not match the network timesteps is
    misaligned and answers a problem; the values could not be trusted against a timestep.

    ``undeclared`` marks an attribute the registry says nothing about, whose values
    are therefore of no known type. Such a column is checked before it is attached,
    because a parameter holds numbers and anything else would either fail the whole
    import or arrive changed. A declared attribute is typed by the registry already.
    """
    kept = KeptProblems(IMPORT_WORDS_BEYOND_THE_CAP)
    if frame.columns.empty:
        return PassOutcome(kept)
    if not frame.index.equals(target.timesteps):
        kept.add((build_misaligned_series_problem(component_type, attribute),))
        return PassOutcome(kept)
    try:
        for component_name in frame.columns:
            if _has_no_name(component_name):
                # The static pass skips a row with no name, so its column here has no
                # component to attach to. Expected, and already reported there.
                continue
            column = frame[component_name]
            if undeclared and not _holds_only_numbers(column):
                logger.warning(
                    "The framework declares nothing about this attribute, and the series is "
                    "not numeric, so it was not imported",
                    extra=NetworkFileWarning.build_log_extra(
                        component_type, str(component_name), attribute
                    ),
                )
                continue
            key = ComponentKey(name=str(component_name), component_type=component_type)
            component = target.base_model.find_component(key)
            if component is None:
                if key.name in target.file_names:
                    continue
                kept.add((build_missing_component_problem(key, attribute),))
                continue
            values = column.to_numpy()
            try:
                parameter = Parameter(attribute=attribute, values=values)
            except ValidationError as refused:
                log_series_left_out(
                    component_type,
                    str(component_name),
                    attribute,
                    values,
                    target.timesteps,
                    refused,
                )
                continue
            # The capability question is already settled by the time a series gets here,
            # and not always by the attribute being declared series-capable: an undeclared
            # column is carried deliberately, so it is not in any ``capable`` set. Letting
            # the component check again would reject exactly those, and would also fail for
            # a generic component of a case-variant type.
            component.set_parameter(parameter, check_capability=False)
    except (ValueError, TypeError) as failure:
        # The entry function reads only these two as a fault in the file. A column that
        # raises one must not take the problems of the columns before it.
        return PassOutcome(kept, failure)
    return PassOutcome(kept)


def import_dynamics(
    base_model: NetworkModel,
    pypsa_network: Any,
    network_components: Any,
) -> PassOutcome:
    """Import per-timestep series from a PyPSA network into ``base_model``, and answer the
    problems of the frames it could not read.

    The timesteps are recorded first, which raises ``StructuredTimestepsError`` for a
    MultiIndex, then each component group's dynamic frames are attached.
    ``network_components`` is the materialised collection the static pass already built;
    this pass reuses it and must not iterate a fresh ``pypsa_network.components``.
    """
    kept = KeptProblems(IMPORT_WORDS_BEYOND_THE_CAP)
    timesteps = find_timesteps(pypsa_network)
    if timesteps is None:
        return PassOutcome(kept)
    # Outside the guard below, so a structured time axis still stops the translate step
    # at once, with no series problem beside the one that explains it.
    base_model.timesteps = timesteps

    series_fields = _build_series_fields_by_type(base_model.framework_name)
    declared_fields = _build_declared_by_type(base_model.framework_name)
    holds_results = False
    try:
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
                        "This component type is not in the %r registry, generated from pypsa "
                        "%s, so its per-timestep series were not imported",
                        base_model.framework_name,
                        read_registry_version(),
                        extra=NetworkFileWarning.build_log_extra(component_type),
                    )
                continue
            capable = series_fields[normalised]
            declared = declared_fields[normalised]
            target = _SeriesTarget(base_model, timesteps, _build_file_names(components))
            for attribute, frame in _build_dynamic_frames(components).items():
                undeclared = attribute not in capable
                if undeclared and not _can_still_import(declared, attribute):
                    holds_results = holds_results or _is_a_result(declared, attribute, frame)
                    continue
                series = _set_series(target, component_type, attribute, frame, undeclared)
                kept.add_kept(series.kept)
                if series.stopped_by is not None:
                    return PassOutcome(kept, series.stopped_by)
    except (ValueError, TypeError) as failure:
        # The entry function reads only these two as a fault in the file. A group that
        # raises one must not take the problems of the groups before it.
        return PassOutcome(kept, failure)
    if holds_results:
        logger.warning(
            "The file holds the results of a solve, and the import left them out. Solve "
            "the network to get its results.",
            extra=NetworkFileWarning.build_log_extra(RESULTS_LOCATION),
        )
    return PassOutcome(kept)


def _is_a_result(declared: ComponentType, attribute: str, frame: pd.DataFrame) -> bool:
    """An unsolved network holds each output's frame too, with no column."""
    found = declared.find_parameter_type(attribute)
    return found is not None and found.is_output_field and not frame.columns.empty
