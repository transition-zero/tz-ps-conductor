from __future__ import annotations

import json
import logging
import re
from collections.abc import Iterable
from dataclasses import dataclass, field
from numbers import Real
from typing import Any, NamedTuple

import pandas as pd
import xarray as xr
from tz_ps_models import InvalidNetworkFileError, LocatedMessage, NetworkFileWarning
from tz_ps_pypsa.registry import UNSET, build_standard_type_table, parse_default

logger = logging.getLogger(__name__)

_SNAPSHOTS = "snapshots"
_META = "meta"
_SNAPSHOT_LABELS = ("snapshot", "period", "timestep")
_SNAPSHOT_WEIGHTINGS = ("objective", "stores", "generators")
# The one weighting PyPSA wrote before it split it into the other three. PyPSA reads it
# into all three, and only when the file holds none of them (`pypsa/network/io.py`).
_LEGACY_SNAPSHOT_WEIGHTING = "weightings"
# numpy's `datetime64` and `timedelta64`, the two dtypes a snapshot index may hold.
_DATE_DTYPE_KINDS = frozenset({"M", "m"})
# How pypsa spells the two numbers a solve wrote about the whole network.
_OBJECTIVE = "network__objective"
_OBJECTIVE_CONSTANT = "network__objective_constant"
_INVESTMENT_PERIODS = "investment_periods"
_INVESTMENT_PERIOD_WEIGHTINGS = ("objective", "years")
_WEIGHTS_SHOWN = 5
# How pypsa spells the two extra containers in a NetCDF file: `<list_name>_t_<attr>`
# for a per-timestep frame, `<list_name>_pw_<attr>` for a piecewise curve.
_TIME_INFIX = "_t_"
_CURVE_INFIX = "_pw_"
# How pypsa spells the stochastic scenarios of a file, and the levels it names in each
# frame of a network that holds them.
_SCENARIO = "scenario"
_SCENARIO_WEIGHT = "scenario_weight"
_WEIGHT = "weight"
_NAME = "name"
_CURVES_WITH_SCENARIOS = "curves-with-stochastic-scenarios"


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
    snapshot_weightings: pd.DataFrame
    meta: dict[str, Any]
    objective: float | None = None
    objective_constant: float | None = None
    scenario_weightings: pd.DataFrame = field(default_factory=pd.DataFrame)
    """Shaped as `pypsa.Network.scenario_weightings`: a row for each stochastic scenario
    in file order, and no row for a file that holds none. Where it has rows, each static
    frame is indexed by scenario and name, and each dynamic frame has those two levels
    of columns, as pypsa holds them."""


def build_network(dataset: xr.Dataset, registry: dict[str, Any]) -> ReadNetwork:
    snapshots = _read_snapshots(dataset)
    # Snapshots that carry their period are refused further on, so a period weighting is
    # left out only of a file whose snapshots have one level.
    if not isinstance(snapshots, pd.MultiIndex):
        _log_investment_period_weightings_left_out(dataset)
    scenario_weightings = _read_scenario_weightings(dataset)
    if scenario_weightings.empty:
        groups = _build_groups(dataset, registry, snapshots)
    else:
        groups = _build_scenario_groups(dataset, registry, snapshots, scenario_weightings.index)
    return ReadNetwork(
        name=str(dataset.attrs.get("network_name", "")),
        components=groups,
        snapshots=snapshots,
        snapshot_weightings=_read_snapshot_weightings(dataset, snapshots),
        meta=_read_meta(dataset),
        objective=_read_number(dataset, _OBJECTIVE),
        objective_constant=_read_number(dataset, _OBJECTIVE_CONSTANT),
        scenario_weightings=scenario_weightings,
    )


def _build_groups(
    dataset: xr.Dataset, registry: dict[str, Any], snapshots: pd.Index | None
) -> list[ComponentGroup]:
    by_list_name = {entry["list_name"]: name for name, entry in registry["components"].items()}
    for list_name in _list_unregistered_groups(dataset, by_list_name):
        by_list_name[list_name] = list_name
    owned = _build_owned_variables(dataset, sorted(by_list_name, key=len, reverse=True))
    return [
        _build_group(
            dataset, list_name, by_list_name[list_name], registry, owned[list_name], snapshots
        )
        for list_name in sorted(by_list_name)
    ]


def _read_scenario_weightings(dataset: xr.Dataset) -> pd.DataFrame:
    if _SCENARIO not in dataset.dims:
        return pd.DataFrame()
    scenarios = pd.Index([_as_text(value) for value in dataset[_SCENARIO].values], name=_SCENARIO)
    weights = (
        dataset[_SCENARIO_WEIGHT].values
        if _holds_variable_over(dataset, _SCENARIO_WEIGHT, _SCENARIO)
        else float("nan")
    )
    # A weight that is no number is refused with the dimension, by the import.
    return pd.DataFrame({_WEIGHT: weights}, index=scenarios)


def _build_scenario_groups(
    dataset: xr.Dataset, registry: dict[str, Any], snapshots: pd.Index | None, scenarios: pd.Index
) -> list[ComponentGroup]:
    _validate_no_curve_varies(dataset)
    by_scenario = [
        _build_groups(dataset.isel({_SCENARIO: position}), registry, snapshots)
        for position in range(len(scenarios))
    ]
    return [
        _build_group_of_every_scenario(scenarios, list(held))
        for held in zip(*by_scenario, strict=True)
    ]


def _build_group_of_every_scenario(
    scenarios: pd.Index, held: list[ComponentGroup]
) -> ComponentGroup:
    first = held[0]
    return ComponentGroup(
        name=first.name,
        empty=first.empty,
        defaults=first.defaults,
        static=pd.concat(
            [group.static for group in held], keys=scenarios, names=[_SCENARIO, _NAME]
        ),
        dynamic={
            attribute: pd.concat(
                [group.dynamic[attribute] for group in held],
                axis=1,
                keys=scenarios,
                names=[_SCENARIO, _NAME],
            )
            for attribute in first.dynamic
        },
        piecewise=first.piecewise,
    )


def _validate_no_curve_varies(dataset: xr.Dataset) -> None:
    """pypsa holds no curve on a network with stochastic scenarios, so it writes no such
    file, and a curve for each of them is a shape nothing here reads."""
    curves = sorted(
        str(name)
        for name in dataset.data_vars
        if _CURVE_INFIX in str(name) and _SCENARIO in dataset[name].dims
    )
    if curves:
        raise InvalidNetworkFileError(
            [
                LocatedMessage(
                    type=_CURVES_WITH_SCENARIOS,
                    message=(
                        f"The file holds a piecewise curve for each stochastic scenario "
                        f"({', '.join(curves)}), and PyPSA takes no curve on a network with "
                        "stochastic scenarios. Take the curves or the stochastic scenarios "
                        "out of the file, then import it again."
                    ),
                )
            ]
        )


def _read_number(dataset: xr.Dataset, attribute: str) -> float | None:
    """``numbers.Real``, not ``float``: a NetCDF attribute comes back as a numpy scalar of
    whatever width the file holds, and only ``float64`` subclasses ``float``."""
    held = dataset.attrs.get(attribute)
    if not isinstance(held, Real) or isinstance(held, bool) or pd.isna(held):
        return None
    return float(held)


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
        return _build_snapshot_index(dataset[_SNAPSHOTS].values)
    if len(levels) == 1:
        return _build_snapshot_index(dataset[levels[0]].values)
    return pd.MultiIndex.from_arrays([dataset[name].values for name in levels])


def _build_snapshot_index(values: Any) -> pd.Index:
    # `.item()` on a nanosecond `datetime64` or `timedelta64` answers an `int`, because
    # `datetime` and `timedelta` hold no nanoseconds, so a date axis or a duration axis
    # would come back as a count of nanoseconds.
    if values.dtype.kind in _DATE_DTYPE_KINDS:
        dates: pd.Index = pd.Index(values)
        return dates
    labels: pd.Index = pd.Index([_as_scalar(value) for value in values])
    return labels


def _read_snapshot_weightings(dataset: xr.Dataset, snapshots: pd.Index | None) -> pd.DataFrame:
    """Shaped as `pypsa.Network.snapshot_weightings`, a column for each weighting the file
    holds, so the importer reads a file and a network in memory alike."""
    if snapshots is None:
        return pd.DataFrame()
    held = {
        name: dataset[variable].values
        for name in _SNAPSHOT_WEIGHTINGS
        if _holds_variable_over(dataset, variable := f"{_SNAPSHOTS}_{name}", _SNAPSHOTS)
    }
    legacy = f"{_SNAPSHOTS}_{_LEGACY_SNAPSHOT_WEIGHTING}"
    if not held and _holds_variable_over(dataset, legacy, _SNAPSHOTS):
        held = dict.fromkeys(_SNAPSHOT_WEIGHTINGS, dataset[legacy].values)
    return pd.DataFrame(held, index=snapshots)


def _log_investment_period_weightings_left_out(dataset: xr.Dataset) -> None:
    for weighting in _INVESTMENT_PERIOD_WEIGHTINGS:
        variable = f"{_INVESTMENT_PERIODS}_{weighting}"
        if not _holds_variable_over(dataset, variable, _INVESTMENT_PERIODS):
            continue
        counts = pd.Series(dataset[variable].values).value_counts(dropna=False)
        if (counts.index == 1).all():
            continue
        logger.warning(
            "The investment period weighting `%s` is left out, because Conductor keeps no "
            "investment periods. The file holds %s.",
            weighting,
            _build_weights_summary(counts),
            extra=NetworkFileWarning.build_log_extra(variable),
        )


def _holds_variable_over(dataset: xr.Dataset, variable: str, dimension: str) -> bool:
    return variable in dataset.data_vars and dataset[variable].dims == (dimension,)


def _build_weights_summary(counts: pd.Series) -> str:
    shown = [
        f"{value} on {count} period{'' if count == 1 else 's'}"
        for value, count in counts.head(_WEIGHTS_SHOWN).items()
    ]
    rest = counts.iloc[_WEIGHTS_SHOWN:]
    if not rest.empty:
        shown.append(f"{len(rest)} other values on {rest.sum()} periods")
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
    declared = _build_defaults_frame(registry, component_type)
    defaults = _build_defaults_with_ports(
        declared,
        (registry["components"].get(component_type) or {}).get("port_expansion"),
        from_file.columns,
    )
    # A file holds NaN in a further port's column for each component that does not use the
    # port, and PyPSA reads that cell as the default.
    ported = from_file.columns.intersection(defaults.index.difference(declared.index))
    from_file[ported] = from_file[ported].fillna(defaults.loc[ported, "default"])
    static = _build_over_the_shipped_catalogue(component_type, from_file, defaults)
    return ComponentGroup(
        name=component_type,
        empty=static.index.empty,
        defaults=defaults,
        static=static,
        dynamic=_build_dynamic_frames(dataset, owned.dynamic, snapshots),
        piecewise=_build_piecewise_frames(dataset, owned.piecewise),
    )


def _build_defaults_with_ports(
    defaults: pd.DataFrame, expansion: dict[str, Any] | None, columns: Iterable[str]
) -> pd.DataFrame:
    """Declares each family's attribute for every further port the file has a bus for, as
    PyPSA does: a file with ``bus2`` declares ``efficiency2`` and ``p2`` too."""
    if not expansion:
        return defaults
    bus = re.compile(f"bus(?P<port>{expansion['port_pattern']})")
    ports = sorted(
        {found["port"] for column in columns if (found := bus.fullmatch(str(column)))}, key=int
    )
    added = {
        f"{family['name']}{port}": defaults.loc[family["base"]]
        for port in ports
        for family in expansion["families"]
        if family["base"] in defaults.index and f"{family['name']}{port}" not in defaults.index
    }
    return pd.concat([defaults, pd.DataFrame(added).T]) if added else defaults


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
    return combined.fillna(defaults["default"])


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
