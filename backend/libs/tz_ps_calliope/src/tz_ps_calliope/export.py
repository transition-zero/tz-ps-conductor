"""A Calliope network as the definition and data tables ``calliope.read_dict`` takes.

Calliope loads data tables one after another and a later table overwrites an earlier one
where both set a value, so inheritance from a Tech to its TechNodes is resolved here:
every exported value sits at exactly one level and no two tables set one coordinate,
whatever order Calliope reads them in.
"""

from __future__ import annotations

from collections import defaultdict
from collections.abc import Iterable, Mapping, Sequence
from dataclasses import dataclass, replace
from typing import Any, Final

import numpy as np
import numpy.typing as npt
import pandas as pd
from tz_ps_models import ComponentModel, NetworkModel, ValueKind
from tz_ps_models.values import normalise_series

from tz_ps_calliope.attribute_names import parse_attribute_name
from tz_ps_calliope.capacities import CAPACITY_FAMILIES
from tz_ps_calliope.component_types import FREE_TEXT, GLOBAL, NODE, TECH, TECH_NODE
from tz_ps_calliope.import_network import SETTINGS
from tz_ps_calliope.maths import build_math_export
from tz_ps_calliope.registry import read_registry_version
from tz_ps_calliope.rules import GLOBAL_NAME

SeriesKey = tuple[str, str]
"""(component_type, attribute)."""

# Settings for a tech that Calliope reads from the definition, not from a data table.
_DEFINITION_INPUTS: Final = frozenset({"base_tech", "link_from", "link_to"})
_CARRIER_FLAGS: Final = ("carrier_in", "carrier_out", "carrier_export")
_NOT_INPUTS: Final = frozenset({"tech", "node", *SETTINGS, "math"})
_OPERATE: Final = "operate"

_Coordinates = tuple[tuple[str, str], ...]


@dataclass(frozen=True)
class CalliopeModelDefinition:
    definition: dict[str, Any]
    data_tables: dict[str, pd.DataFrame]
    """``data_table_dfs``: each named by its entry in ``definition["data_tables"]``."""
    math_files: dict[str, Mapping[str, Any]]
    """Relative path -> content, for the solver to write beside the definition."""


@dataclass(frozen=True)
class _Row:
    coordinates: _Coordinates
    """(dimension, label) pairs, dimensions sorted."""
    family: str
    value: Any


def build_model_definition(
    model: NetworkModel,
    series: Mapping[SeriesKey, pd.DataFrame],
    appended_math: Mapping[str, Mapping[str, Any]] | None = None,
    appended_data: Mapping[str, Mapping[str, Any]] | None = None,
    mode: str | None = None,
) -> CalliopeModelDefinition:
    """Series come from ``series`` alone, as frames with a column per component and a
    row per timestep; a series the model holds is ignored. ``appended_math`` is applied
    after the network's own maths, and ``appended_data`` becomes ``data_definitions``.
    ``mode`` is the run's, in place of the stored setting. In operate each capacity is
    exported under its own name too, at its maximum, as operate reads it."""
    by_type = _group_by_type(model)
    held = _collect_inputs(model, by_type, series)
    settings = _find_global(by_type)
    if mode is not None:
        settings["mode"] = mode
    math = build_math_export(settings.get("math"), str(settings.get("mode", "base")), appended_math)
    rows = _build_rows(by_type, held)
    if settings.get("mode") == _OPERATE:
        rows += _build_capacity_rows(rows)
    tables, entries = _build_tables(rows, pd.DatetimeIndex(model.timesteps))
    definition: dict[str, Any] = {
        "config": _build_config(model, settings, math.extra_math, math.math_paths),
        "techs": {tech.name: _build_tech(tech) for tech in by_type[TECH]},
        "nodes": _build_nodes(by_type),
    }
    if entries:
        definition["data_tables"] = entries
    if appended_data:
        definition["data_definitions"] = dict(appended_data)
    return CalliopeModelDefinition(definition, tables, math.math_files)


def _group_by_type(model: NetworkModel) -> defaultdict[str, list[ComponentModel]]:
    grouped: defaultdict[str, list[ComponentModel]] = defaultdict(list)
    for component in model.components:
        grouped[component.component_type].append(component)
    return grouped


def _find_global(by_type: Mapping[str, list[ComponentModel]]) -> dict[str, Any]:
    named = [held for held in by_type.get(GLOBAL, []) if held.name == GLOBAL_NAME]
    return dict(named[0].metadata) if named else {}


def _build_config(
    model: NetworkModel,
    settings: Mapping[str, Any],
    extra_math: list[str],
    math_paths: dict[str, str],
) -> dict[str, Any]:
    init: dict[str, Any] = {"name": model.name, "calliope_version": read_registry_version()}
    if "mode" in settings:
        init["mode"] = settings["mode"]
    if extra_math:
        init["extra_math"] = extra_math
    if math_paths:
        init["math_paths"] = math_paths
    build = {key: settings[key] for key in ("ensure_feasibility", "objective") if key in settings}
    return {"init": init, "build": build} if build else {"init": init}


def _build_tech(tech: ComponentModel) -> dict[str, Any]:
    metadata = tech.metadata
    built: dict[str, Any] = {key: metadata[key] for key in sorted(_DEFINITION_INPUTS & {*metadata})}
    carriers: defaultdict[str, list[str]] = defaultdict(list)
    for attribute, value in metadata.items():
        flag, carrier = _find_carrier(attribute)
        if flag and value is True:
            carriers[flag].append(carrier)
    built |= {flag: sorted(carriers[flag]) for flag in _CARRIER_FLAGS if carriers[flag]}
    built |= {key: tech.unmapped[key] for key in sorted(FREE_TEXT & {*tech.unmapped})}
    return built


def _find_carrier(attribute: str) -> tuple[str, str]:
    parsed = parse_attribute_name(attribute)
    labels = dict(parsed.dimensions)
    if parsed.family not in _CARRIER_FLAGS or set(labels) != {"carriers"}:
        return "", ""
    return parsed.family, labels["carriers"]


def _build_nodes(by_type: Mapping[str, list[ComponentModel]]) -> dict[str, Any]:
    techs_at: defaultdict[str, dict[str, None]] = defaultdict(dict)
    for tech_node in by_type.get(TECH_NODE, []):
        techs_at[str(tech_node.metadata["node"])][str(tech_node.metadata["tech"])] = None
    return {node.name: {"techs": techs_at[node.name]} for node in by_type.get(NODE, [])}


def _collect_inputs(
    model: NetworkModel,
    by_type: Mapping[str, list[ComponentModel]],
    series: Mapping[SeriesKey, pd.DataFrame],
) -> dict[tuple[str, str], dict[str, Any]]:
    """Every input value held, by (type, component name) then attribute: a constant from
    the component, its parameters or its ``unmapped``, a series from its frame column."""
    held: defaultdict[tuple[str, str], dict[str, Any]] = defaultdict(dict)
    for component_type, components in by_type.items():
        declared = model.find_component_type(component_type)
        for component in components:
            values = held[(component_type, component.name)]
            for attribute, value in component.metadata.items():
                if attribute in _NOT_INPUTS or (
                    declared and declared.is_output_attribute(attribute)
                ):
                    continue
                values[attribute] = value
            values |= {k: v for k, v in component.unmapped.items() if k not in FREE_TEXT}
            for parameter in component.parameters:
                if parameter.value_kind is ValueKind.CONSTANT and not (
                    declared and declared.is_output_attribute(parameter.attribute)
                ):
                    values[parameter.attribute] = parameter.values[0]
    for (component_type, attribute), frame in series.items():
        declared = model.find_component_type(component_type)
        if declared and declared.is_output_attribute(attribute):
            continue
        for name in frame.columns:
            held[(component_type, str(name))][attribute] = _read_column(frame[name])
    return held


def _read_column(column: pd.Series) -> npt.NDArray[np.float64]:
    values = column.to_numpy()
    # Only a column that is not float64 is checked, so a solve's frames are not copied.
    return values if values.dtype == np.float64 else normalise_series(values)


def _build_rows(
    by_type: Mapping[str, list[ComponentModel]], held: Mapping[tuple[str, str], dict[str, Any]]
) -> list[_Row]:
    rows: list[_Row] = []
    for component in by_type.get(GLOBAL, []):
        if component.name == GLOBAL_NAME:
            rows += _build_component_rows({}, held.get((GLOBAL, component.name), {}))
    for component in by_type.get(NODE, []):
        rows += _build_component_rows(
            {"nodes": component.name}, held.get((NODE, component.name), {})
        )
    for tech in by_type.get(TECH, []):
        rows += _build_tech_rows(tech, by_type.get(TECH_NODE, []), held)
    return rows


def _build_capacity_rows(rows: Sequence[_Row]) -> list[_Row]:
    maxima = {f"{family}_max": family for family in CAPACITY_FAMILIES}
    return [replace(row, family=maxima[row.family]) for row in rows if row.family in maxima]


def _build_tech_rows(
    tech: ComponentModel,
    tech_nodes: Iterable[ComponentModel],
    held: Mapping[tuple[str, str], dict[str, Any]],
) -> list[_Row]:
    """One tech-level row for an attribute no TechNode holds; otherwise one node-level
    row per TechNode, its own value or else the Tech's, and no tech-level row."""
    at_tech = {
        k: v for k, v in held.get((TECH, tech.name), {}).items() if k not in _DEFINITION_INPUTS
    }
    at_tech = {k: v for k, v in at_tech.items() if _find_carrier(k)[0] == ""}
    at_nodes = {
        str(tech_node.metadata["node"]): held.get((TECH_NODE, tech_node.name), {})
        for tech_node in tech_nodes
        if tech_node.metadata.get("tech") == tech.name
    }
    overridden = {attribute for values in at_nodes.values() for attribute in values}
    rows = _build_component_rows(
        {"techs": tech.name}, {k: v for k, v in at_tech.items() if k not in overridden}
    )
    for node, values in sorted(at_nodes.items()):
        merged = {k: v for k, v in at_tech.items() if k in overridden} | values
        rows += _build_component_rows({"nodes": node, "techs": tech.name}, merged)
    return rows


def _build_component_rows(component: Mapping[str, str], values: Mapping[str, Any]) -> list[_Row]:
    rows = []
    for attribute, value in values.items():
        parsed = parse_attribute_name(attribute)
        coordinates = {**component, **dict(parsed.dimensions)}
        rows.append(_Row(tuple(sorted(coordinates.items())), parsed.family, value))
    return rows


def _build_tables(
    rows: Sequence[_Row], timesteps: pd.DatetimeIndex
) -> tuple[dict[str, pd.DataFrame], dict[str, dict[str, Any]]]:
    constants: defaultdict[tuple[tuple[str, ...], str], list[_Row]] = defaultdict(list)
    series: defaultdict[tuple[str, ...], list[_Row]] = defaultdict(list)
    for row in rows:
        dimensions = tuple(dimension for dimension, _ in row.coordinates)
        if isinstance(row.value, np.ndarray):
            series[dimensions].append(row)
        else:
            constants[(dimensions, _find_kind(row.value))].append(row)
    tables: dict[str, pd.DataFrame] = {}
    entries: dict[str, dict[str, Any]] = {}
    for (dimensions, kind), grouped in sorted(constants.items()):
        name = f"constant__{_name_dimensions(dimensions)}__{kind}"
        tables[name] = _build_constant_table(dimensions, grouped)
        entries[name] = {"table": name, "rows": [*dimensions, "inputs"]}
    for dimensions, grouped in sorted(series.items()):
        name = f"series__{_name_dimensions(dimensions)}"
        tables[name] = _build_series_table(dimensions, grouped, timesteps)
        entries[name] = {"table": name, "rows": "timesteps", "columns": [*dimensions, "inputs"]}
    return tables, entries


def _find_kind(value: Any) -> str:
    if isinstance(value, bool):
        return "bool"
    if isinstance(value, str):
        return "string"
    return "number"


def _name_dimensions(dimensions: tuple[str, ...]) -> str:
    return "_".join(dimensions) or "no_dimensions"


def _build_index(dimensions: tuple[str, ...], rows: Sequence[_Row]) -> pd.Index:
    """A flat index when there is no dimension: Calliope names an input after a
    one-level MultiIndex key, which is a tuple."""
    if not dimensions:
        return pd.Index([row.family for row in rows], name="inputs")
    return pd.MultiIndex.from_tuples(
        [(*(label for _, label in row.coordinates), row.family) for row in rows],
        names=[*dimensions, "inputs"],
    )


def _build_constant_table(dimensions: tuple[str, ...], rows: Sequence[_Row]) -> pd.DataFrame:
    index = _build_index(dimensions, rows)
    is_number = _find_kind(rows[0].value) == "number"
    values = [float(row.value) if is_number else row.value for row in rows]
    return pd.DataFrame({"value": values}, index=index)


def _build_series_table(
    dimensions: tuple[str, ...], rows: Sequence[_Row], timesteps: pd.DatetimeIndex
) -> pd.DataFrame:
    columns = _build_index(dimensions, rows)
    values = {column: row.value for column, row in zip(columns, rows, strict=True)}
    return pd.DataFrame(values, index=timesteps, columns=columns)
