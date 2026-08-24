"""Turns a PyPSA NetCDF dataset into the shape the framework's importer consumes.

The importer has always been duck-typed: it asks a network for its components, and each
component group for its name, its static table, its declared defaults and its
per-timestep frames. It never imports the framework. So a dataset can be projected into
that same shape, and the importer cannot tell the difference.

The file is flat. A static value is `generators_p_nom`, a per-timestep one is
`generators_t_p_max_pu`, and the names in between come from an index dimension. What
the file does not carry is which attributes exist, what they default to, and which are
outputs. Those come from the registry, which is the whole reason this needs no runtime.
"""

from __future__ import annotations

from types import SimpleNamespace
from typing import Any, NamedTuple

import pandas as pd
import xarray as xr
from tz_ps_pypsa.registry import UNSET, interpret_default, standard_type_table

_SNAPSHOTS = "snapshots"
# The timesteps themselves, not the dimension, which is only their position.
_SNAPSHOT_LABELS = "snapshots_snapshot"
# Written alongside the timesteps and describing them, not naming them.
_SNAPSHOT_WEIGHTINGS = frozenset({"objective", "stores", "generators"})


def project(dataset: xr.Dataset, registry: dict[str, Any]) -> SimpleNamespace:
    """Build a network-shaped object from `dataset`, described by `registry`."""
    by_list_name = {entry["list_name"]: name for name, entry in registry["components"].items()}
    owned = _owned_variables(dataset, sorted(by_list_name, key=len, reverse=True))
    snapshots = _snapshots(dataset)

    groups = [
        _group(dataset, list_name, by_list_name[list_name], registry, owned[list_name], snapshots)
        for list_name in sorted(by_list_name)
    ]
    return SimpleNamespace(
        name=str(dataset.attrs.get("network_name", "")),
        components=groups,
        snapshots=snapshots,
    )


def _snapshots(dataset: xr.Dataset) -> pd.Index | None:
    """The timesteps a per-timestep frame is indexed by.

    Taken from the labels the file stores, not from the dimension: the dimension is
    positional, so reading it gives 0, 1, 2 where the network's timesteps are dates.
    """
    if _SNAPSHOTS not in dataset.dims:
        return None
    levels = _snapshot_levels(dataset)
    if not levels:
        positions: pd.Index = pd.Index([_scalar(v) for v in dataset[_SNAPSHOTS].values])
        return positions
    if len(levels) == 1:
        labels: pd.Index = pd.Index(dataset[levels[0]].values)
        return labels
    # More than one level is a structured index, which this framework's models refuse.
    # Handed over as the tuples it is rather than flattened: refusing it here would put
    # the rule in a reader, where a second framework's reader would have to repeat it.
    return pd.MultiIndex.from_arrays([dataset[name].values for name in levels])


def _snapshot_levels(dataset: xr.Dataset) -> list[str]:
    """The variables naming the timesteps, in file order.

    A flat index writes one. A structured one writes a variable per level, named for
    that level, so they are found by removing the weightings, which are the only other
    thing written against this dimension.
    """
    return [
        str(name)
        for name in dataset.data_vars
        if str(name).startswith(f"{_SNAPSHOTS}_")
        and str(name)[len(_SNAPSHOTS) + 1 :] not in _SNAPSHOT_WEIGHTINGS
        and dataset[name].dims == (_SNAPSHOTS,)
    ]


def _group(
    dataset: xr.Dataset,
    list_name: str,
    component_type: str,
    registry: dict[str, Any],
    owned: _Owned,
    snapshots: pd.Index | None,
) -> SimpleNamespace:
    names = _component_names(dataset, list_name)
    if names.empty:
        static = _shipped_catalogue(component_type)
    else:
        static = _static(dataset, owned.static, names)
    return SimpleNamespace(
        name=component_type,
        # Whether the file holds components of this type, not whether it holds any
        # values for them. A file records only what differs from a default, so a
        # component every one of whose attributes is default has no column at all, and
        # pandas calls a frame with rows but no columns empty.
        empty=static.index.empty,
        defaults=_defaults(registry, component_type),
        static=static,
        dynamic=_dynamic(dataset, owned.dynamic, snapshots),
    )


def _shipped_catalogue(component_type: str) -> pd.DataFrame:
    """The types the framework ships, for a component type that has a catalogue.

    A file records only the type rows it changed, or none at all, because the framework
    puts its whole catalogue into every network it builds. Without this a line would
    name a type the model does not hold, and the importer would have no row to decide
    about. It keeps only the referenced and the edited, exactly as before.
    """
    return standard_type_table(component_type)


def _component_names(dataset: xr.Dataset, list_name: str) -> pd.Index:
    """The names of the components of one type, from the index dimension."""
    dim = f"{list_name}_i"
    if dim not in dataset.dims:
        return pd.Index([], dtype=object)
    return pd.Index([str(v) for v in dataset[dim].values])


class _Owned(NamedTuple):
    """One type's variables, split by kind and keyed by attribute."""

    static: dict[str, str]
    dynamic: dict[str, str]


def _owned_variables(dataset: xr.Dataset, ordered: list[str]) -> dict[str, _Owned]:
    """Each type's variables, found in a single walk of the file.

    A variable belongs to one type, so the file is read through once rather than once
    per type. `ordered` is longest first, so `storage_units_p_nom` is not read as the
    `storage` type.
    """
    owned = {list_name: _Owned({}, {}) for list_name in ordered}
    for variable in dataset.data_vars:
        name = str(variable)
        for list_name in ordered:
            if name.startswith(f"{list_name}_t_"):
                owned[list_name].dynamic[name[len(list_name) + 3 :]] = name
                break
            if name.startswith(f"{list_name}_"):
                owned[list_name].static[name[len(list_name) + 1 :]] = name
                break
    return owned


def _static(dataset: xr.Dataset, owned: dict[str, str], names: pd.Index) -> pd.DataFrame:
    columns: dict[str, list[Any]] = {}
    for attribute, variable in owned.items():
        values = dataset[variable].values
        if len(values) != len(names):
            continue
        columns[attribute] = [_scalar(v) for v in values]
    return pd.DataFrame(columns, index=names)


def _dynamic(
    dataset: xr.Dataset, owned: dict[str, str], snapshots: pd.Index | None
) -> dict[str, pd.DataFrame]:
    """One frame per per-timestep attribute, indexed by snapshot, one column per
    component that carries a series for it."""
    if snapshots is None:
        return {}
    frames: dict[str, pd.DataFrame] = {}
    for attribute, variable in owned.items():
        array = dataset[variable]
        columns = [dim for dim in array.dims if dim != _SNAPSHOTS]
        if not columns:
            continue
        held = [str(v) for v in dataset[columns[0]].values]
        frames[attribute] = pd.DataFrame(array.values, index=snapshots, columns=held)
    return frames


def _defaults(registry: dict[str, Any], component_type: str) -> pd.DataFrame:
    """What the framework declares for a type: every attribute, its default, its status.

    The file says nothing about any of this. The importer needs the status to leave
    solved outputs behind, and the default to leave out a value equal to it.
    """
    entry = registry["components"].get(component_type) or {}
    rows = entry.get("attributes", [])
    if not rows:
        return pd.DataFrame(columns=["default", "status"])
    return pd.DataFrame(
        {
            "default": {row["attribute"]: _default(row) for row in rows},
            "status": {row["attribute"]: row["status"] for row in rows},
        }
    )


# What the framework leaves in a column when an attribute has no declared default:
# empty text for a string, and a missing number for everything else.
_TEXT_TYPES = frozenset({"string", "geometry"})


def _default(row: dict[str, str]) -> Any:
    """A declared default as a value, not as the text it was written in.

    The importer leaves out an attribute equal to its default and compares the file's
    value against this, so the two have to be the same kind of thing. Left as text,
    `0.0` would never equal `"0."`. Left as a missing number, an unset string attribute
    would never equal the empty text a file actually holds, and every component
    carrying one would import an attribute it does not have.
    """
    unset = "" if row.get("type") in _TEXT_TYPES else float("nan")
    interpreted = interpret_default(row["default"])
    if interpreted is UNSET or interpreted == "NaN":
        return unset
    return interpreted


def _scalar(value: Any) -> Any:
    """A numpy scalar as a plain Python one, and bytes as text.

    Not the framework importer's ``_to_python_scalar``, which also turns NaN into the
    string "NaN". That happens downstream, after the importer has used ``pd.isna`` on
    the raw value to tell an unset attribute from a set one.
    """
    item = getattr(value, "item", None)
    plain = item() if callable(item) else value
    if isinstance(plain, bytes):
        return plain.decode("utf-8")
    return plain
