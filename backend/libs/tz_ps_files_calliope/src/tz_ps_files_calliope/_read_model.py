"""The ReadModel built from a Calliope model's inputs, config and maths, whichever file
they were read from."""

from __future__ import annotations

import logging
from collections.abc import Mapping
from typing import Any, Final

import pandas as pd
import xarray as xr
from tz_ps_calliope import ReadModel
from tz_ps_calliope.conductor_attribute import CONDUCTOR_ATTRIBUTE
from tz_ps_calliope.math_yaml import hash_math_content
from tz_ps_calliope.registry import Dtype, EntryKind, load_registry, read_registry_version
from tz_ps_calliope.rules import CONSTRAINTS_MATH_NAME, GLOBAL_NAME
from tz_ps_models import NetworkFileWarning
from tz_ps_ports import LoadFailureReason, NetworkLoadError

from tz_ps_files_calliope._representable import (
    DERIVED_INPUTS,
    list_undeclared_inputs,
    validate_config,
    validate_inputs,
    validate_labels,
    validate_tech_level_values,
    validate_tech_node_names,
)

logger = logging.getLogger(__name__)

_TIMESTEP_WEIGHTS = "timestep_weights"


def listify(value: Any) -> list[Any]:
    """NetCDF stores a one-element list as its element and an empty one as an array."""
    if value is None:
        return []
    if isinstance(value, str):
        return [value]
    return list(value)


# A file exported before the rename applies its constraints under this name. Its attribute
# is no longer read, so the maths and its lookups are left out as well; kept, they would
# apply on every solve as maths the user cannot see as constraints.
_OLD_CONSTRAINTS_MATH_NAME: Final = "composer_constraints"


def _read_mapping(parent: Mapping[str, Any], key: str, path: str) -> Mapping[str, Any]:
    """The mapping ``parent`` holds under ``key``, empty when it holds nothing."""
    value = parent.get(key)
    if value is None:
        return {}
    if not isinstance(value, Mapping):
        raise NetworkLoadError(LoadFailureReason.UNREADABLE_CONTENT, f"{path} is not a mapping")
    return value


def build_read_model(inputs: xr.Dataset, decoded: Mapping[str, Any], fallback: str) -> ReadModel:
    config = decoded["config"]
    init = _read_mapping(config, "init", "config.init")
    build = _read_mapping(config, "build", "config.build")
    validate_config(init, _read_mapping(decoded, "runtime", "runtime"))
    validate_labels(inputs)
    math = _read_mapping(_read_mapping(decoded, "math", "math"), "init", "math.init")
    conductor = inputs.attrs.get(CONDUCTOR_ATTRIBUTE)
    applies_constraints_math = CONSTRAINTS_MATH_NAME in math
    if conductor is None and applies_constraints_math:
        _log_constraints_math_left_out()
    elif conductor is not None and not applies_constraints_math:
        # The attribute outlives an edit that removes the maths, and the constraints it holds
        # are then not the ones the file solves under.
        _log_conductor_attribute_left_out()
        conductor = None
    if _OLD_CONSTRAINTS_MATH_NAME in math:
        _log_old_constraints_math_left_out()
    for name in (CONSTRAINTS_MATH_NAME, _OLD_CONSTRAINTS_MATH_NAME):
        inputs = _remove_constraint_lookups(inputs, math, name)
    applied = _build_math(init, math)
    custom = _list_custom_inputs(applied)
    validate_inputs(inputs, custom.keys())
    undeclared = list_undeclared_inputs(inputs, custom.keys())
    inputs = _leave_out_undeclared_series(inputs, undeclared)
    undeclared = [name for name in undeclared if name in inputs.data_vars]
    timesteps = _read_timesteps(inputs)
    inputs = inputs.assign_coords(timesteps=timesteps) if len(timesteps) else inputs
    read = ReadModel(
        name=str(init.get("name") or fallback),
        timesteps=timesteps,
        inputs=_read_inputs(inputs, custom),
        active_pairs=_read_active_pairs(inputs),
        settings=_read_settings(init, build),
        math=applied,
        custom_parameters=frozenset(custom),
        undeclared_inputs=frozenset(undeclared),
        conductor=conductor,
    )
    validate_tech_level_values(read)
    validate_tech_node_names(read)
    return read


def _log_conductor_attribute_left_out() -> None:
    logger.warning(
        "The file holds the `%s` attribute but no `%s` maths, so its constraints are left out.",
        CONDUCTOR_ATTRIBUTE,
        CONSTRAINTS_MATH_NAME,
        extra=NetworkFileWarning.build_log_extra("constraints"),
    )


def _log_constraints_math_left_out() -> None:
    logger.warning(
        "The file holds the `%s` maths but no `%s` attribute, so the maths and its "
        "constraints are left out.",
        CONSTRAINTS_MATH_NAME,
        CONDUCTOR_ATTRIBUTE,
        extra=NetworkFileWarning.build_log_extra("constraints"),
    )


def _log_old_constraints_math_left_out() -> None:
    logger.warning(
        "The file holds the `%s` maths of a build from before Composer was renamed "
        "Conductor, so the maths and its constraints are left out.",
        _OLD_CONSTRAINTS_MATH_NAME,
        extra=NetworkFileWarning.build_log_extra("constraints"),
    )


def _remove_constraint_lookups(
    inputs: xr.Dataset, files: Mapping[str, Any], name: str
) -> xr.Dataset:
    path = f"math.init.{name}"
    maths = _read_mapping(files, name, path)
    declared = _read_mapping(maths, "lookups", f"{path}.lookups")
    return inputs.drop_vars([name for name in inputs.data_vars if name in declared])


def _leave_out_undeclared_series(inputs: xr.Dataset, undeclared: list[str]) -> xr.Dataset:
    """A component's ``unmapped`` holds constants only, so an undeclared input that varies
    over timesteps cannot be kept. It is left out and each component that held it is told,
    rather than refusing a file the rest of which Conductor can represent."""
    series = [name for name in undeclared if "timesteps" in inputs[name].dims]
    for name in series:
        for component_type, component_name in _list_holders(inputs[name]):
            logger.warning(
                'the input "%s" is declared neither by Calliope %s nor by the model\'s custom '
                "maths, and varies over timesteps, which `unmapped` cannot hold; it is left out",
                name,
                read_registry_version(),
                extra=NetworkFileWarning.build_log_extra(
                    component_type, component_name, name, value_left_out=True
                ),
            )
    return inputs.drop_vars(series)


def _list_holders(variable: xr.DataArray) -> list[tuple[str, str]]:
    """The Tech, Node or Global a value is indexed at. A value over both nodes and techs is
    located at the Tech, because the component that holds it depends on the other values."""
    values = variable.to_series().dropna()
    for dimension, component_type in (("techs", "Tech"), ("nodes", "Node")):
        if dimension in variable.dims:
            held = values.index.get_level_values(dimension).unique()
            return [(component_type, str(label)) for label in held]
    return [("Global", GLOBAL_NAME)]


def _read_timesteps(inputs: xr.Dataset) -> pd.DatetimeIndex:
    """Naive, in UTC: a hand-made file can decode to an aware index."""
    if "timesteps" not in inputs.coords:
        return pd.DatetimeIndex([])
    aware = pd.to_datetime(inputs["timesteps"].to_numpy(), utc=True)
    return pd.DatetimeIndex(aware).tz_localize(None)


def _read_inputs(inputs: xr.Dataset, custom: Mapping[str, Any]) -> dict[str, pd.Series]:
    lookups = _list_bool_lookups(custom)
    read: dict[str, pd.Series] = {}
    for name, variable in inputs.data_vars.items():
        if name in DERIVED_INPUTS:
            continue
        values = _read_variable(variable)
        if name in lookups:
            values = values.astype(bool)
        if name == _TIMESTEP_WEIGHTS:
            if not bool((values == 1).all()):
                _log_timestep_weights_left_out()
            continue
        if not values.empty:
            read[str(name)] = values
    return read


def _log_timestep_weights_left_out() -> None:
    logger.warning(
        "the timestep weights are not all 1, and are left out: Calliope %s weighs every "
        "timestep of a model that is not clustered 1, and Conductor refuses clustering",
        read_registry_version(),
        extra=NetworkFileWarning.build_log_extra(
            "Global", GLOBAL_NAME, _TIMESTEP_WEIGHTS, value_left_out=True
        ),
    )


def _read_variable(variable: xr.DataArray) -> pd.Series:
    if not variable.dims:
        return pd.Series([variable.item()]).dropna()
    return variable.to_series().dropna()


def _list_bool_lookups(custom: Mapping[str, Any]) -> set[str]:
    """NetCDF stores a boolean as an integer, so the declared dtype says which to cast."""
    declared = {
        entry.name
        for entry in load_registry().entries.values()
        if entry.kind is EntryKind.LOOKUP and entry.dtype is Dtype.BOOL
    }
    return declared | {
        name
        for name, entry in custom.items()
        if isinstance(entry, Mapping) and entry.get("dtype") == Dtype.BOOL
    }


def _read_active_pairs(inputs: xr.Dataset) -> tuple[tuple[str, str], ...]:
    if "active" not in inputs.data_vars:
        raise NetworkLoadError(
            LoadFailureReason.UNREADABLE_CONTENT, "the file says no tech is active at any node"
        )
    active = inputs["active"].to_series().dropna()
    held = active[active.astype(bool)].index
    nodes, techs = held.get_level_values("nodes"), held.get_level_values("techs")
    return tuple(sorted({(str(n), str(t)) for n, t in zip(nodes, techs, strict=True)}))


def _read_settings(init: Mapping[str, Any], build: Mapping[str, Any]) -> dict[str, Any]:
    settings = {"mode": init.get("mode") or "base"}
    settings |= {key: build[key] for key in ("ensure_feasibility", "objective") if key in build}
    return settings


def _build_math(
    init: Mapping[str, Any], files: Mapping[str, Any]
) -> dict[str, Mapping[str, Any] | None]:
    """The applied maths in Calliope's order: the names in ``extra_math``, each with its
    content, or None for a built-in file left as the pinned version has it; then a
    replacement for base or the mode."""
    built_in = load_registry().math_files
    applied: dict[str, Mapping[str, Any] | None] = {}
    for name in listify(init.get("extra_math")):
        if name in (CONSTRAINTS_MATH_NAME, _OLD_CONSTRAINTS_MATH_NAME):
            continue
        content = _read_math_file(files, name)
        is_pinned = name in built_in and _is_pinned(name, content)
        applied[str(name)] = None if is_pinned or content is None else content
    for name in dict.fromkeys(("base", init.get("mode") or "base")):
        content = _read_math_file(files, name)
        if name not in applied and content is not None and not _is_pinned(name, content):
            applied[name] = content
    return applied


def _read_math_file(files: Mapping[str, Any], name: str) -> Mapping[str, Any] | None:
    content = files.get(name)
    if content is not None and not isinstance(content, Mapping):
        raise NetworkLoadError(
            LoadFailureReason.UNREADABLE_CONTENT, f"math.init.{name} is not a mapping"
        )
    return content


def _is_pinned(name: str, content: Any) -> bool:
    return hash_math_content(content) == load_registry().math_files[name].sha256


def _list_custom_inputs(applied: Mapping[str, Mapping[str, Any] | None]) -> dict[str, Any]:
    """Each parameter or lookup the applied maths declares and the registry does not,
    with its declaration."""
    declared = {
        name
        for name, entry in load_registry().entries.items()
        if entry.kind in (EntryKind.PARAMETER, EntryKind.LOOKUP)
    }
    custom: dict[str, Any] = {}
    for name, content in applied.items():
        for section in ("parameters", "lookups"):
            entries = _read_mapping(content or {}, section, f"math.init.{name}.{section}")
            custom |= {name: entry for name, entry in entries.items() if name not in declared}
    return custom
