"""A Calliope NetCDF file read with xarray alone.

Calliope writes three groups: ``inputs`` (the data), ``results`` (empty before a solve)
and ``attrs``, whose attributes hold the model's ``config``, ``math``, ``runtime`` and
``definition`` as YAML text, as ``calliope/io.py`` serialises them.
"""

from __future__ import annotations

from collections.abc import Mapping
from pathlib import Path
from typing import Any

import pandas as pd
import xarray as xr
from tz_ps_calliope import ReadModel
from tz_ps_calliope.math_yaml import hash_math_content, load_calliope_yaml
from tz_ps_calliope.registry import Dtype, EntryKind, load_registry
from tz_ps_ports import LoadFailureReason, NetworkLoadError
from tz_ps_reader_support import open_dataset

from tz_ps_reader_calliope._representable import (
    DERIVED_INPUTS,
    validate_config,
    validate_inputs,
    validate_labels,
)


def read_netcdf_model(path: Path | str) -> ReadModel:
    with open_dataset(path, group="attrs") as attributes:
        decoded = decode_attributes(dict(attributes.attrs))
    if not isinstance(decoded.get("config"), Mapping):
        raise NetworkLoadError(
            LoadFailureReason.UNREADABLE_CONTENT, "the file holds no Calliope model config"
        )
    with open_dataset(path, group="inputs") as inputs:
        return build_read_model(inputs.load(), decoded, Path(path).stem)


def decode_attributes(attributes: dict[str, Any]) -> dict[str, Any]:
    """Undo ``calliope.io._serialise``: dictionaries were written as YAML, booleans as
    integers, None as the text "None", and a one-element list as its element."""
    for name in _listify(attributes.pop("serialised_dicts", [])):
        attributes[name] = load_calliope_yaml(attributes[name])
    for name in _listify(attributes.pop("serialised_bools", [])):
        attributes[name] = bool(attributes[name])
    for name in _listify(attributes.pop("serialised_nones", [])):
        attributes[name] = None
    for name in _listify(attributes.pop("serialised_single_element_list", [])):
        attributes[name] = _listify(attributes[name])
    for name in _listify(attributes.pop("serialised_sets", [])):
        attributes[name] = _listify(attributes[name])
    return attributes


def _listify(value: Any) -> list[Any]:
    """NetCDF stores a one-element list as its element and an empty one as an array."""
    if value is None:
        return []
    if isinstance(value, str):
        return [value]
    return list(value)


def build_read_model(inputs: xr.Dataset, decoded: Mapping[str, Any], fallback: str) -> ReadModel:
    config = decoded["config"]
    init: Mapping[str, Any] = config.get("init") or {}
    validate_config(init, decoded.get("runtime") or {})
    validate_labels(inputs)
    applied = _build_math(init, (decoded.get("math") or {}).get("init") or {})
    custom = _list_custom_inputs(applied)
    validate_inputs(inputs, custom.keys())
    timesteps = _read_timesteps(inputs)
    inputs = inputs.assign_coords(timesteps=timesteps) if len(timesteps) else inputs
    return ReadModel(
        name=str(init.get("name") or fallback),
        timesteps=timesteps,
        inputs=_read_inputs(inputs, custom),
        active_pairs=_read_active_pairs(inputs),
        settings=_read_settings(init, config.get("build") or {}),
        math=applied,
        custom_parameters=frozenset(custom),
    )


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
        if name == "timestep_weights" and bool((values == 1).all()):
            continue
        if not values.empty:
            read[str(name)] = values
    return read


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
    for name in _listify(init.get("extra_math")):
        content = files.get(name)
        is_pinned = name in built_in and _is_pinned(name, content)
        applied[str(name)] = None if is_pinned or content is None else content
    for name in dict.fromkeys(("base", init.get("mode") or "base")):
        content = files.get(name)
        if name not in applied and content is not None and not _is_pinned(name, content):
            applied[name] = content
    return applied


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
    for content in applied.values():
        for section in ("parameters", "lookups"):
            entries = (content or {}).get(section) or {}
            custom |= {name: entry for name, entry in entries.items() if name not in declared}
    return custom
