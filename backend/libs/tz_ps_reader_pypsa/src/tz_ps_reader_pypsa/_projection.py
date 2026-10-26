from __future__ import annotations

import json
import logging
from dataclasses import dataclass
from typing import Any, NamedTuple

import pandas as pd
import xarray as xr
from tz_ps_models import NetworkFileWarning
from tz_ps_pypsa.registry import UNSET, build_standard_type_table, parse_default

logger = logging.getLogger(__name__)

_SNAPSHOTS = "snapshots"
_META = "meta"
_SNAPSHOT_LABELS = ("snapshot", "period", "timestep")
# `weightings` is the one column PyPSA wrote before it split it into the other three.
_SNAPSHOT_WEIGHTINGS = ("objective", "stores", "generators", "weightings")
_WEIGHTS_SHOWN = 5
# How pypsa spells the two extra containers in a NetCDF file: `<list_name>_t_<attr>`
# for a per-timestep frame, `<list_name>_pw_<attr>` for a piecewise curve.
_TIME_INFIX = "_t_"
_CURVE_INFIX = "_pw_"


# The field names below are the contract with the importer, which reaches for each
# of them by name on whatever object it is handed. Renaming one here does not break
# a type check, because the importer's parameters are typed `Any`; it breaks the
# import.


@dataclass(frozen=True)
class ComponentGroup:
    name: str
    empty: bool
    defaults: pd.DataFrame
    static: pd.DataFrame
    dynamic: dict[str, pd.DataFrame]
    piecewise: dict[str, pd.DataFrame]


@dataclass(frozen=True)
class ReadNetwork:
    name: str
    components: list[ComponentGroup]
    snapshots: pd.Index | None
    meta: dict[str, Any]


def build_network(dataset: xr.Dataset, registry: dict[str, Any]) -> ReadNetwork:
    by_list_name = {entry["list_name"]: name for name, entry in registry["components"].items()}
    for list_name in _list_unregistered_groups(dataset, by_list_name):
        by_list_name[list_name] = list_name
    owned = _build_owned_variables(dataset, sorted(by_list_name, key=len, reverse=True))
    snapshots = _read_snapshots(dataset)
    _log_snapshot_weightings_left_out(dataset)

    groups = [
        _build_group(
            dataset, list_name, by_list_name[list_name], registry, owned[list_name], snapshots
        )
        for list_name in sorted(by_list_name)
    ]
    return ReadNetwork(
        name=str(dataset.attrs.get("network_name", "")),
        components=groups,
        snapshots=snapshots,
        meta=_read_meta(dataset),
    )


def _read_meta(dataset: xr.Dataset) -> dict[str, Any]:
    held = dataset.attrs.get(_META)
    if held is None:
        return {}
    try:
        meta = json.loads(held)
    except (TypeError, ValueError):
        _warn_of_meta("The file's `meta` is not valid JSON, so it is read as empty.")
        return {}
    if not isinstance(meta, dict):
        _warn_of_meta("The file's `meta` is not a JSON object, so it is read as empty.")
        return {}
    return meta


def _warn_of_meta(message: str) -> None:
    logger.warning("%s", message, extra=NetworkFileWarning.build_log_extra(_META))


def _read_snapshots(dataset: xr.Dataset) -> pd.Index | None:
    if _SNAPSHOTS not in dataset.dims:
        return None
    levels = _read_snapshot_levels(dataset)
    if not levels:
        positions: pd.Index = pd.Index([_as_scalar(v) for v in dataset[_SNAPSHOTS].values])
        return positions
    if len(levels) == 1:
        labels: pd.Index = pd.Index(dataset[levels[0]].values)
        return labels
    return pd.MultiIndex.from_arrays([dataset[name].values for name in levels])


def _log_snapshot_weightings_left_out(dataset: xr.Dataset) -> None:
    for weighting in _SNAPSHOT_WEIGHTINGS:
        variable = f"{_SNAPSHOTS}_{weighting}"
        if variable not in dataset.data_vars or dataset[variable].dims != (_SNAPSHOTS,):
            continue
        counts = pd.Series(dataset[variable].values).value_counts(dropna=False)
        if (counts.index == 1).all():
            continue
        logger.warning(
            "The snapshot weighting `%s` is left out, because Composer keeps no snapshot "
            "weightings: a solve weights every snapshot 1. The file holds %s.",
            weighting,
            _build_weights_summary(counts),
            extra=NetworkFileWarning.build_log_extra(variable),
        )


def _build_weights_summary(counts: pd.Series) -> str:
    shown = [
        f"{value} on {count} snapshot{'' if count == 1 else 's'}"
        for value, count in counts.head(_WEIGHTS_SHOWN).items()
    ]
    rest = counts.iloc[_WEIGHTS_SHOWN:]
    if not rest.empty:
        shown.append(f"{len(rest)} other values on {rest.sum()} snapshots")
    return ", ".join(shown)


def _read_snapshot_levels(dataset: xr.Dataset) -> list[str]:
    return [
        str(name)
        for name in dataset.data_vars
        if str(name).startswith(f"{_SNAPSHOTS}_")
        and str(name)[len(_SNAPSHOTS) + 1 :] in _SNAPSHOT_LABELS
        and dataset[name].dims == (_SNAPSHOTS,)
    ]


def _build_group(
    dataset: xr.Dataset,
    list_name: str,
    component_type: str,
    registry: dict[str, Any],
    owned: _Owned,
    snapshots: pd.Index | None,
) -> ComponentGroup:
    names = _read_component_names(dataset, list_name)
    from_file = pd.DataFrame() if names.empty else _build_static_frame(dataset, owned.static, names)
    defaults = _build_defaults_frame(registry, component_type)
    static = _build_over_the_shipped_catalogue(component_type, from_file, defaults)
    return ComponentGroup(
        name=component_type,
        empty=static.index.empty,
        defaults=defaults,
        static=static,
        dynamic=_build_dynamic_frames(dataset, owned.dynamic, snapshots),
        piecewise=_build_piecewise_frames(dataset, owned.piecewise),
    )


def _build_over_the_shipped_catalogue(
    component_type: str, from_file: pd.DataFrame, defaults: pd.DataFrame
) -> pd.DataFrame:
    # Emptiness is judged by index: a row whose every value is default writes no
    # columns, and pandas calls a frame with rows and no columns empty.
    shipped = build_standard_type_table(component_type)
    if shipped.index.empty or from_file.index.empty:
        return from_file if shipped.index.empty else shipped
    combined = pd.concat([from_file, shipped])
    combined = combined[~combined.index.duplicated(keep="first")]
    for column in combined.columns:
        if column in defaults.index:
            combined[column] = combined[column].fillna(defaults.at[column, "default"])
    return combined


def _list_unregistered_groups(dataset: xr.Dataset, known: dict[str, str]) -> list[str]:
    found = []
    for dim in dataset.dims:
        name = str(dim)
        if not name.endswith("_i"):
            continue
        list_name = name[:-2]
        # A per-timestep frame and a piecewise curve index their columns the same way,
        # so without these tests `generators_t_p_max_pu_i` and
        # `generators_pw_marginal_cost_i` each read as a component type.
        if list_name in known or _TIME_INFIX in list_name or _CURVE_INFIX in list_name:
            continue
        found.append(list_name)
    return found


def _read_component_names(dataset: xr.Dataset, list_name: str) -> pd.Index:
    dim = f"{list_name}_i"
    if dim not in dataset.dims:
        return pd.Index([], dtype=object)
    return pd.Index([_as_text(v) for v in dataset[dim].values])


class _Owned(NamedTuple):
    static: dict[str, str]
    dynamic: dict[str, str]
    piecewise: dict[str, str]


def _build_owned_variables(dataset: xr.Dataset, ordered: list[str]) -> dict[str, _Owned]:
    owned = {list_name: _Owned({}, {}, {}) for list_name in ordered}
    for variable in dataset.data_vars:
        name = str(variable)
        for list_name in ordered:
            bucket = _find_bucket(owned[list_name], name, list_name)
            if bucket is None:
                continue
            container, attribute = bucket
            container[attribute] = name
            break
    return owned


def _find_bucket(owned: _Owned, variable: str, list_name: str) -> tuple[dict[str, str], str] | None:
    """Which of the three containers a variable belongs in, and under what attribute.

    The infix tests come first: a curve is named `generators_pw_marginal_cost`, so the
    plain prefix matches it too and would file it as a static column named
    `pw_marginal_cost`.
    """
    for infix, container in ((_TIME_INFIX, owned.dynamic), (_CURVE_INFIX, owned.piecewise)):
        prefix = f"{list_name}{infix}"
        if variable.startswith(prefix):
            return container, variable[len(prefix) :]
    if variable.startswith(f"{list_name}_"):
        return owned.static, variable[len(list_name) + 1 :]
    return None


def _build_static_frame(
    dataset: xr.Dataset, owned: dict[str, str], names: pd.Index
) -> pd.DataFrame:
    columns: dict[str, list[Any]] = {}
    for attribute, variable in owned.items():
        values = dataset[variable].values
        if len(values) != len(names):
            continue
        columns[attribute] = [_as_scalar(v) for v in values]
    return pd.DataFrame(columns, index=names)


def _build_dynamic_frames(
    dataset: xr.Dataset, owned: dict[str, str], snapshots: pd.Index | None
) -> dict[str, pd.DataFrame]:
    if snapshots is None:
        return {}
    frames: dict[str, pd.DataFrame] = {}
    for attribute, variable in owned.items():
        array = dataset[variable]
        columns = [dim for dim in array.dims if dim != _SNAPSHOTS]
        if not columns:
            continue
        held = [_as_text(v) for v in dataset[columns[0]].values]
        frames[attribute] = pd.DataFrame(array.values, index=snapshots, columns=held)
    return frames


def _build_piecewise_frames(dataset: xr.Dataset, owned: dict[str, str]) -> dict[str, pd.DataFrame]:
    """The curves, shaped as pypsa shapes them in memory: a breakpoint per row, and a
    (component name, attribute) pair per column. The importer reads that shape from
    a pypsa object too, so the file path and the in-process path share one reader."""
    frames: dict[str, pd.DataFrame] = {}
    for attribute, variable in owned.items():
        array = dataset[variable]
        names_dim, attributes_dim = _read_curve_dimensions(array)
        if names_dim is None or attributes_dim is None:
            continue
        breakpoints = [dim for dim in array.dims if dim not in (names_dim, attributes_dim)]
        ordered = array.transpose(*breakpoints, names_dim, attributes_dim)
        columns = pd.MultiIndex.from_product(
            [
                [_as_text(v) for v in dataset[names_dim].values],
                [_as_text(v) for v in dataset[attributes_dim].values],
            ],
            names=["name", "attribute"],
        )
        frames[attribute] = pd.DataFrame(ordered.values.reshape(-1, len(columns)), columns=columns)
    return frames


def _read_curve_dimensions(array: xr.DataArray) -> tuple[Any, Any]:
    """A curve's component-name dimension and its attribute dimension, by suffix."""
    attributes = next((dim for dim in array.dims if str(dim).endswith("_attr_i")), None)
    names = next((dim for dim in array.dims if str(dim).endswith("_i") and dim != attributes), None)
    return names, attributes


def _build_defaults_frame(registry: dict[str, Any], component_type: str) -> pd.DataFrame:
    entry = registry["components"].get(component_type) or {}
    rows = entry.get("attributes", [])
    if not rows:
        return pd.DataFrame(columns=["default", "status"])
    return pd.DataFrame(
        {
            "default": {row["attribute"]: _parse_default(row) for row in rows},
            "status": {row["attribute"]: row["status"] for row in rows},
        }
    )


_TEXT_TYPES = frozenset({"string", "geometry"})


def _parse_default(row: dict[str, str]) -> Any:
    unset = "" if row.get("type") in _TEXT_TYPES else float("nan")
    interpreted = parse_default(row["default"])
    if interpreted is UNSET or interpreted == "NaN":
        return unset
    return interpreted


def _as_text(value: Any) -> str:
    # Decoded, not printed. A file holding text as fixed-width characters - which any
    # writer that is not xarray may do - gives bytes back, and `str(b"bus")` is
    # `"b'bus'"`, so a bus named `bus` would arrive under a name nothing references.
    return str(_as_scalar(value))


def _as_scalar(value: Any) -> Any:
    item = getattr(value, "item", None)
    plain = item() if callable(item) else value
    if isinstance(plain, bytes):
        return plain.decode("utf-8")
    return plain
