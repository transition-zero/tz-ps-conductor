"""The PyPSA results import pass.

A solved PyPSA network holds the solver's values in the same frames as the inputs, under
the attributes the registry gives the status ``Output``. A stored network keeps a result
as a parameter beside its component and never as a field of it, so this pass attaches one
parameter for each value it reads.

The columns are walked rather than the registry, so a port family member such as a
link's ``p2`` is read under its own name and typed by the family's base.
"""

from __future__ import annotations

import logging
from collections.abc import Iterator, Sequence
from dataclasses import dataclass
from typing import Any

import pandas as pd
from pydantic import ValidationError
from tz_ps_models import (
    OBJECTIVE,
    OBJECTIVE_CONSTANT,
    ComponentKey,
    ComponentType,
    NamedModel,
    NetworkFileWarning,
    NetworkModel,
    NetworkStatus,
)
from tz_ps_models.parameter import (
    Parameter,
    ParameterGroup,
    ParameterType,
    SeriesSupport,
    ValueKind,
    ValueType,
)
from tz_ps_models.values import MetadataValue

from tz_ps_pypsa.models import component_types
from tz_ps_pypsa.scalar_values import is_scalar_equal
from tz_ps_pypsa.statics import (
    _find_imported_component_type,
    _get_first_column,
    _has_no_name,
    _is_missing,
)

logger = logging.getLogger(__name__)

_NUMBERS = frozenset({ValueType.FLOAT, ValueType.INT})

# PyPSA fills the per-unit impedances of this group from the inputs in
# `calculate_dependent_values()`, which a consistency check alone runs, so a value under it
# is no evidence of a solve.
_DERIVED_FROM_THE_INPUTS = ParameterGroup.ELECTRICAL


@dataclass(frozen=True)
class _ResultGroup:
    component_type: str
    """The file's spelling, which the component pass filed its components under."""

    declared: ComponentType
    components: Any


@dataclass(frozen=True)
class _ResultValue:
    key: ComponentKey
    attribute: str
    value_kind: ValueKind
    values: Any


def import_results(
    base_model: NetworkModel,
    pypsa_network: Any,
    network_components: Sequence[Any],
    timesteps: Any,
) -> None:
    """Attach the results the file holds, and report the network as solved.

    PyPSA holds a column for each result whether the network was solved or not, so a file
    nobody solved holds the registry default in every one. Such a file attaches nothing
    and keeps the status it has.
    """
    groups = tuple(_iterate_result_groups(network_components))
    # Decided before a value is read: a file nobody solved must cost no parameter.
    if not any(_holds_a_solved_value(base_model, group, timesteps) for group in groups):
        return
    for group in groups:
        _set_group_results(base_model, group, timesteps)
    base_model.status = NetworkStatus.SUCCEEDED
    _set_objective(base_model, pypsa_network)


def _iterate_result_groups(network_components: Sequence[Any]) -> Iterator[_ResultGroup]:
    for components in network_components:
        group = _find_result_group(components)
        if group is not None:
            yield group


def _find_result_group(components: Any) -> _ResultGroup | None:
    component_type = _find_imported_component_type(components)
    if component_type is None:
        return None
    declared = _find_declared_type(component_type)
    return None if declared is None else _ResultGroup(component_type, declared, components)


def _find_declared_type(component_type: str) -> ComponentType | None:
    wanted = NamedModel.normalise_name(component_type, "component type")
    return next((declared for declared in component_types if _is_named(declared, wanted)), None)


def _is_named(declared: ComponentType, wanted: str) -> bool:
    return NamedModel.normalise_name(declared.name, "component type") == wanted


def _find_number_result(declared: ComponentType, attribute: str) -> ParameterType | None:
    """The result the attribute names, where a parameter can carry its values. A parameter
    carries numbers alone, so a result the registry types as text answers None."""
    found = declared.find_parameter_type(attribute)
    if found is None or not found.is_output_field or found.value_type not in _NUMBERS:
        return None
    return found


def _build_static_frame(components: Any) -> pd.DataFrame | None:
    statics = getattr(components, "static", None)
    return statics if isinstance(statics, pd.DataFrame) else None


def _build_dynamic_frames(components: Any) -> dict[str, pd.DataFrame]:
    dynamic = getattr(components, "dynamic", None)
    return dynamic if isinstance(dynamic, dict) else {}


def _set_group_results(base_model: NetworkModel, group: _ResultGroup, timesteps: Any) -> None:
    _set_constant_results(base_model, group)
    _set_series_results(base_model, group, timesteps)
    for attribute in _iterate_text_results(group):
        _log_text_result(group.component_type, attribute)


def _set_constant_results(base_model: NetworkModel, group: _ResultGroup) -> None:
    for value in _iterate_constants(group):
        _set_result(base_model, value)


def _set_series_results(base_model: NetworkModel, group: _ResultGroup, timesteps: Any) -> None:
    for attribute, frame in _iterate_result_frames(group):
        if not frame.index.equals(timesteps):
            _log_misaligned_result(group.component_type, attribute)
            continue
        for value in _iterate_frame_values(frame, group, attribute):
            _set_result(base_model, value)


def _holds_a_solved_value(base_model: NetworkModel, group: _ResultGroup, timesteps: Any) -> bool:
    """Whether the file holds a value under this type that no unsolved file would hold.

    PyPSA keeps no result column at all for a result nobody worked out, so a series is such
    a value. Only a value this reader could attach counts: a number, on the file's own
    timesteps, for a component the file holds. A frame of text, one indexed by other
    timesteps, or one naming only components that are not there attaches nothing, so it
    says nothing about a solve.
    """
    return _holds_a_non_default_constant(group) or _holds_an_attachable_series(
        base_model, group, timesteps
    )


def _holds_an_attachable_series(
    base_model: NetworkModel, group: _ResultGroup, timesteps: Any
) -> bool:
    return any(
        _is_an_attachable_column(base_model, group, frame, component_name)
        for _, frame in _iterate_result_frames(group)
        if frame.index.equals(timesteps)
        for component_name in frame.columns
    )


def _is_an_attachable_column(
    base_model: NetworkModel, group: _ResultGroup, frame: pd.DataFrame, component_name: Any
) -> bool:
    if _has_no_name(component_name):
        return False
    if base_model.find_component(_build_key(group, component_name)) is None:
        return False
    column = frame[component_name]
    return bool(pd.api.types.is_numeric_dtype(column.dtype)) and not bool(column.isna().all())


def _holds_a_non_default_constant(group: _ResultGroup) -> bool:
    return any(
        _is_a_value_of_its_own(value, read.default)
        for read in _iterate_constant_columns(group)
        if read.parameter_group is not _DERIVED_FROM_THE_INPUTS
        for value in read.column
    )


@dataclass(frozen=True)
class _ConstantColumn:
    attribute: str
    column: pd.Series
    default: MetadataValue | None
    parameter_group: ParameterGroup | None


def _iterate_constant_columns(group: _ResultGroup) -> Iterator[_ConstantColumn]:
    statics = _build_static_frame(group.components)
    if statics is None:
        return
    for column_name in statics.columns:
        attribute = str(column_name)
        found = _find_number_result(group.declared, attribute)
        if found is None or found.series_support is not SeriesSupport.NONE:
            continue
        yield _ConstantColumn(
            attribute, _get_first_column(statics, attribute), found.default, found.group
        )


def _iterate_result_frames(group: _ResultGroup) -> Iterator[tuple[str, pd.DataFrame]]:
    for attribute, frame in _build_dynamic_frames(group.components).items():
        found = _find_number_result(group.declared, attribute)
        if found is None or found.series_support is SeriesSupport.NONE or frame.columns.empty:
            continue
        yield attribute, frame


def _iterate_constants(group: _ResultGroup) -> Iterator[_ResultValue]:
    for read in _iterate_constant_columns(group):
        yield from _iterate_column_values(read.column, group, read.attribute)


def _iterate_column_values(
    column: pd.Series, group: _ResultGroup, attribute: str
) -> Iterator[_ResultValue]:
    for component_name, value in column.items():
        if _has_no_name(component_name) or _is_missing(value):
            continue
        yield _ResultValue(
            key=_build_key(group, component_name),
            attribute=attribute,
            value_kind=ValueKind.CONSTANT,
            values=[value],
        )


def _iterate_frame_values(
    frame: pd.DataFrame, group: _ResultGroup, attribute: str
) -> Iterator[_ResultValue]:
    for component_name in frame.columns:
        if _has_no_name(component_name):
            continue
        yield _ResultValue(
            key=_build_key(group, component_name),
            attribute=attribute,
            value_kind=ValueKind.SERIES,
            values=frame[component_name].to_numpy(),
        )


def _build_key(group: _ResultGroup, component_name: Any) -> ComponentKey:
    return ComponentKey(name=str(component_name), component_type=group.component_type)


def _iterate_text_results(group: _ResultGroup) -> Iterator[str]:
    """Each attribute whose result is text and holds a value the file would not hold
    unsolved. PyPSA keeps such a column on every network, so a column of defaults says
    nothing and is not worth a warning."""
    statics = _build_static_frame(group.components)
    if statics is None:
        return
    for column_name in statics.columns:
        found = group.declared.find_parameter_type(str(column_name))
        if found is None or not found.is_output_field or found.value_type in _NUMBERS:
            continue
        column = _get_first_column(statics, str(column_name))
        if any(_is_a_value_of_its_own(value, found.default) for value in column):
            yield str(column_name)


def _is_a_value_of_its_own(value: Any, default: MetadataValue | None) -> bool:
    return not _is_missing(value) and _is_non_default(value, default)


def _is_non_default(value: Any, default: MetadataValue | None) -> bool:
    if default is None:
        return True
    try:
        return not is_scalar_equal(value, default)
    except (ValueError, TypeError):
        return True


def _set_result(base_model: NetworkModel, value: _ResultValue) -> None:
    component = base_model.find_component(value.key)
    if component is None:
        # The component pass refused the row or left it out, and said so there.
        return
    parameter = _build_parameter(value)
    if parameter is not None:
        component.set_parameter(parameter, check_capability=False)


def _build_parameter(value: _ResultValue) -> Parameter | None:
    try:
        return Parameter(
            attribute=value.attribute, value_kind=value.value_kind, values=value.values
        )
    except (ValidationError, ValueError, TypeError) as refused:
        _log_result_left_out(value, refused)
        return None


def _set_objective(base_model: NetworkModel, pypsa_network: Any) -> None:
    held = (
        (OBJECTIVE, _find_number(pypsa_network, "objective")),
        (OBJECTIVE_CONSTANT, _find_number(pypsa_network, "objective_constant")),
    )
    base_model.metadata = {name: value for name, value in held if value is not None}


def _find_number(pypsa_network: Any, attribute: str) -> float | None:
    """PyPSA raises rather than answering on a network it has no objective for, and an
    older version declares no constant part at all."""
    try:
        found = getattr(pypsa_network, attribute, None)
    except (AttributeError, ValueError, TypeError):
        return None
    if not isinstance(found, (int, float)) or isinstance(found, bool) or _is_missing(found):
        return None
    return float(found)


def _log_result_left_out(value: _ResultValue, refused: Exception) -> None:
    logger.warning(
        "The result could not be stored, so it was not imported: %s",
        refused,
        extra=NetworkFileWarning.build_log_extra(
            value.key.component_type, value.key.name, value.attribute
        ),
    )


def _log_misaligned_result(component_type: str, attribute: str) -> None:
    logger.warning(
        "The result holds one value for each of a different set of timesteps, so it was not "
        "imported",
        extra=NetworkFileWarning.build_log_extra(component_type, attribute=attribute),
    )


def _log_text_result(component_type: str, attribute: str) -> None:
    logger.warning(
        "The result is text, which a component cannot hold, so it was not imported",
        extra=NetworkFileWarning.build_log_extra(component_type, attribute=attribute),
    )
