"""Turns a PyPSA NetCDF dataset into the shape the framework's importer consumes.

The importer is duck-typed: it asks a network for its components, and each component
group for its name, its static table, its declared defaults and its per-timestep
frames. It never imports the framework, so a dataset can be projected into that same
shape and the importer cannot tell the difference.
"""

from __future__ import annotations

from dataclasses import dataclass, field
from typing import Any, NamedTuple

import pandas as pd
import xarray as xr
from tz_ps_pypsa.registry import UNSET, interpret_default, standard_type_table

_SNAPSHOTS = "snapshots"
# The timesteps themselves, not the dimension, which is only their position. A flat
# index writes `snapshot`; a multi-period one writes `period` and `timestep` instead.
_SNAPSHOT_LABELS = ("snapshot", "period", "timestep")


# The field names below are the contract with the importer, which reaches for each of
# them by name on whatever object it is handed. Renaming one here does not break a
# type check, because the importer's parameters are typed `Any`; it breaks the import.


@dataclass(frozen=True)
class Group:
    name: str
    empty: bool
    defaults: pd.DataFrame
    static: pd.DataFrame
    dynamic: dict[str, pd.DataFrame] = field(default_factory=dict)


@dataclass(frozen=True)
class Network:
    name: str
    components: list[Group]
    snapshots: pd.Index | None


def project(dataset: xr.Dataset, registry: dict[str, Any]) -> Network:
    """Build a network-shaped object from `dataset`, described by `registry`."""
    by_list_name = {entry["list_name"]: name for name, entry in registry["components"].items()}
    for list_name in _unregistered_groups(dataset, by_list_name):
        by_list_name[list_name] = list_name
    owned = _owned_variables(dataset, sorted(by_list_name, key=len, reverse=True))
    snapshots = _snapshots(dataset)

    groups = [
        _group(dataset, list_name, by_list_name[list_name], registry, owned[list_name], snapshots)
        for list_name in sorted(by_list_name)
    ]
    return Network(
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
    return pd.MultiIndex.from_arrays([dataset[name].values for name in levels])


def _snapshot_levels(dataset: xr.Dataset) -> list[str]:
    """The variables naming the timesteps, in file order.

    Matched against a known set of names rather than found by subtracting the
    weightings: any other variable written against this dimension would otherwise
    become an index level, turning a flat index into a structured one that the whole
    file is then refused for. An older PyPSA wrote one `snapshots_weightings` where the
    current one writes three separate columns, which is that case exactly.
    """
    return [
        str(name)
        for name in dataset.data_vars
        if str(name).startswith(f"{_SNAPSHOTS}_")
        and str(name)[len(_SNAPSHOTS) + 1 :] in _SNAPSHOT_LABELS
        and dataset[name].dims == (_SNAPSHOTS,)
    ]


def _group(
    dataset: xr.Dataset,
    list_name: str,
    component_type: str,
    registry: dict[str, Any],
    owned: _Owned,
    snapshots: pd.Index | None,
) -> Group:
    names = _component_names(dataset, list_name)
    from_file = pd.DataFrame() if names.empty else _static(dataset, owned.static, names)
    defaults = _defaults(registry, component_type)
    static = _over_the_shipped_catalogue(component_type, from_file, defaults)
    return Group(
        name=component_type,
        # Emptiness is judged by index: a file records only what differs from a
        # default, so a component whose every attribute is default writes no columns,
        # and pandas calls a frame with rows and no columns empty.
        empty=static.index.empty,
        defaults=defaults,
        static=static,
        dynamic=_dynamic(dataset, owned.dynamic, snapshots),
    )


def _over_the_shipped_catalogue(
    component_type: str, from_file: pd.DataFrame, defaults: pd.DataFrame
) -> pd.DataFrame:
    """The file's type rows laid over the catalogue the framework ships.

    A file records only the type rows it changed, so the rows it leaves out are still
    in force and a line may name one of them. A name in both belongs to the file, which
    holds the edited version of it. A cell the file never carried is filled with the
    attribute's declared default, which is what the framework's own reader puts there.
    """
    shipped = standard_type_table(component_type)
    # Emptiness is judged by index, for the reason given in `_group`.
    if shipped.index.empty or from_file.index.empty:
        return from_file if shipped.index.empty else shipped
    combined = pd.concat([from_file, shipped])
    combined = combined[~combined.index.duplicated(keep="first")]
    for column in combined.columns:
        if column in defaults.index:
            combined[column] = combined[column].fillna(defaults.at[column, "default"])
    return combined


def _unregistered_groups(dataset: xr.Dataset, known: dict[str, str]) -> list[str]:
    """Component collections the file holds that the registry does not describe."""
    found = []
    for dim in dataset.dims:
        name = str(dim)
        if not name.endswith("_i"):
            continue
        list_name = name[:-2]
        # A per-timestep frame's columns are indexed the same way as a collection, so
        # without the `_t_` test `generators_t_p_max_pu_i` reads as a component type
        # called `generators_t_p_max_pu`.
        if list_name in known or "_t_" in list_name:
            continue
        found.append(list_name)
    return found


def _component_names(dataset: xr.Dataset, list_name: str) -> pd.Index:
    """The names of the components of one type, from the index dimension."""
    dim = f"{list_name}_i"
    if dim not in dataset.dims:
        return pd.Index([], dtype=object)
    return pd.Index([_text(v) for v in dataset[dim].values])


class _Owned(NamedTuple):
    static: dict[str, str]
    dynamic: dict[str, str]


def _owned_variables(dataset: xr.Dataset, ordered: list[str]) -> dict[str, _Owned]:
    """Each type's variables, found in a single walk of the file.

    `ordered` is longest first, so a type whose name starts with another type's name
    still claims its own variables.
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
        held = [_text(v) for v in dataset[columns[0]].values]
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


_TEXT_TYPES = frozenset({"string", "geometry"})


def _default(row: dict[str, str]) -> Any:
    """A declared default as a value, not as the text it was written in.

    The importer leaves out an attribute equal to its default and compares the file's
    value against this, so the two have to be the same kind of thing. Left as text,
    `0.0` would never equal `"0."`. Left as a missing number, an unset string attribute
    would never equal the empty text a file actually holds.
    """
    unset = "" if row.get("type") in _TEXT_TYPES else float("nan")
    interpreted = interpret_default(row["default"])
    if interpreted is UNSET or interpreted == "NaN":
        return unset
    return interpreted


def _text(value: Any) -> str:
    """A name out of the file, as text.

    Decoded rather than printed. A file holding its text as fixed-width characters -
    which any writer that is not xarray may do - gives bytes back, and `str(b"bus")` is
    `"b'bus'"`, so a bus named `bus` would arrive as `b'bus'` while a generator still
    referenced `bus`.
    """
    return str(_scalar(value))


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
