from __future__ import annotations

import json
from collections.abc import Callable, Mapping, Sequence
from typing import Annotated, Any, Literal, TypedDict

from mcp.server import MCPServer
from mcp.types import CallToolResult
from pydantic import Field
from tz_ps_datawarehouse import RunValuesNotKeptError
from tz_ps_models import (
    COMPONENT_KEY,
    COMPONENT_TYPE_KEY,
    OBJECTIVE_CONSTANT,
    ComponentSelection,
    ComponentType,
    ExtendedFloat,
    NetworkModel,
    NetworkRecord,
    NetworkStatus,
    RunMeasurements,
    RunValueGroup,
    RunValueKind,
    RunValuesQuery,
    RunValueTable,
    ValueKind,
    VersionId,
)
from tz_ps_models.float_array import NON_FINITE_BY_SPELLING, serialize_json_number
from tz_ps_models.framework import get_framework_or_fallback
from tz_ps_runner.fold import build_run_result

from tz_ps_conductor import NetworkNotSolvedError, Project
from tz_ps_conductor.component_type_spellings import ComponentTypeSpellings
from tz_ps_http.mcp.errors import (
    ConstraintHasNoCellsError,
    McpError,
    ResponseTooLargeError,
    TooManyConstraintRowsError,
)
from tz_ps_http.mcp.tool_support import (
    READ_ONLY,
    NamedSource,
    ResponseCap,
    build_named_version,
    build_result,
    build_version_name,
    calculate_next_offset,
    calculate_response_bytes,
    get_declared_type,
    raise_refusals_as_tool_errors,
)

MAX_SUMMARY_PAGE = 100
MAX_NAMED_ROWS = 20
MAX_TIMESTEP_PAGE = 500
TOP_ROW_COUNT = 5
CUSTOM_CONSTRAINTS = "custom_constraints"
GLOBAL_CONSTRAINTS = "global_constraints"
_NO_OBJECTIVE = "the method that wrote this version reports no objective"

CellField = Literal["value", "slack", "dual", "binding"]


class ResultSource(NamedSource):
    current_version_id: str
    current_version_number: int | None
    current_version_title: str | None
    current_version_number_is_shared: bool | None
    input_version_id: str | None
    input_version_number: int | None
    input_version_title: str | None
    input_version_number_is_shared: bool | None
    run_id: str | None
    selection_reason: str


class SummaryGroup(TypedDict):
    group: str
    total: int
    offset: int
    next_offset: int | None
    rows: list[dict[str, Any]]


class ResultsSummary(ResultSource):
    objective: ExtendedFloat | None
    objective_constant: ExtendedFloat | None
    objective_detail: str | None
    solve_seconds: float | None
    timestep_count: int
    groups: list[SummaryGroup]


class OutputSeriesPage(ResultSource):
    type: str
    attribute: str
    total: int
    offset: int
    next_offset: int | None
    timesteps: list[str]
    values: dict[str, list[ExtendedFloat | None]]
    missing_components: list[str]
    weights: dict[str, float | list[float]]
    default_weights: list[str]


class ConstraintRow(TypedDict):
    component_type: str | None
    component: str | None
    location: str | None
    totals: dict[str, ExtendedFloat]
    cells: dict[str, list[ExtendedFloat | None] | None]


class ConstraintCellsPage(ResultSource):
    constraint: str
    total: int
    offset: int
    next_offset: int | None
    timesteps: list[str]
    timestep_indexes: list[int]
    rows: list[ConstraintRow]


def add_result_tools(server: MCPServer, cap: ResponseCap) -> None:
    @server.tool(annotations=READ_ONLY)
    def get_results_summary(
        project: str,
        network: str,
        version_id: str | None = None,
        group: str | None = None,
        name_prefix: str = "",
        limit: Annotated[int, Field(ge=1, le=MAX_SUMMARY_PAGE)] = 20,
        offset: Annotated[int, Field(ge=0)] = 0,
    ) -> Annotated[CallToolResult, ResultsSummary]:
        """Summarise a solve's results: the objective, each constraint, and each
        component's output constants, with no series' values.

        ``version_id`` omitted reads the newest version that holds results, which is
        not the current version once someone edited the network since: compare
        ``version_id`` with ``current_version_id``, and name the version you report.
        Pass the ``version_id`` this answers to every later read. With no ``group``,
        each group answers its ``total`` and its first ``limit`` rows; a group answers
        no rows when the response is full. ``group`` reads one page of one group, from
        ``offset``: ``custom_constraints``, ``global_constraints``, or a component type.
        ``name_prefix`` narrows the components. A constraint with a row for each cell
        answers ``row_count``, how many cells bind and its ``top_rows``, to read with
        read_constraint_cells. A constraint that binds can hold a dual of 0. A value
        that is null is absent, not zero. ``series_lengths`` names each output series,
        to read with read_output_series.
        """
        with raise_refusals_as_tool_errors():
            owner = Project.get(project)
            record, source = _read_result_source(owner, network, version_id)
            build = _build_group_reader(owner, network, record, name_prefix)
            measurements = RunMeasurements.build_from_metadata(record.metadata)
            summary: ResultsSummary = {
                **source,
                "objective": measurements.objective,
                "objective_constant": _as_extended_float(record.metadata.get(OBJECTIVE_CONSTANT)),
                "objective_detail": None if measurements.objective is not None else _NO_OBJECTIVE,
                "solve_seconds": measurements.solve_seconds,
                "timestep_count": len(record.timesteps),
                "groups": [],
            }
            if group is None:
                if offset:
                    raise McpError("offset pages one group; name the group")
                return _build_summary_of_first_pages(
                    summary, build, _list_group_names(record), limit, cap
                )
            page = build(_get_group_name(record, group), offset, limit)

            def build_page(count: int) -> ResultsSummary:
                rows = page["rows"][:count]
                following = calculate_next_offset(offset, len(rows), page["total"])
                return {**summary, "groups": [{**page, "rows": rows, "next_offset": following}]}

            return cap.build_result_within_cap(build_page, limit)

    @server.tool(annotations=READ_ONLY)
    def read_output_series(
        project: str,
        network: str,
        version_id: str,
        component_type: str,
        attribute: str,
        component_names: Annotated[list[str], Field(min_length=1, max_length=MAX_NAMED_ROWS)],
        limit: Annotated[int, Field(ge=1, le=MAX_TIMESTEP_PAGE)] = 100,
        offset: Annotated[int, Field(ge=0)] = 0,
    ) -> Annotated[CallToolResult, OutputSeriesPage]:
        """Read the values of one output ``attribute`` of up to 20 named components of one
        ``component_type``, over one window of timesteps.

        ``values`` holds one list for each component, in the order of ``timesteps``. A
        null is a cell with no stored value, not zero. ``weights`` holds each snapshot
        weighting over the same window, as one number when the whole window holds it;
        use them for an energy or a cost, and do not assume hourly timesteps.
        ``default_weights`` names the weightings the network does not set, which are 1.
        The count of components times ``limit`` has a cap, 3,000 unless the server sets
        another, and a refusal names the ``limit`` it permits. Pass ``next_offset`` back
        as ``offset`` while it is not null.
        """
        with raise_refusals_as_tool_errors():
            cap.validate_value_count(len(component_names), limit)
            owner = Project.get(project)
            record, source = _read_result_source(owner, network, version_id)
            spellings = ComponentTypeSpellings.build_for_framework(record.framework_name)
            declared = get_declared_type(spellings, component_type)
            read = owner.read_output_series(
                network,
                version_id=record.version.version_id,
                url_tokens=(declared.url_token,),
                attributes=(attribute,),
                component_names=component_names,
                offset=offset,
                limit=limit,
            )
            body = json.loads(b"".join(read.iterate_json()))
            values = body["series"].get(declared.url_token, {}).get(attribute, {})
            model = _read_results_model(owner, network, record, [declared])
            weights = model.build_snapshot_weightings()

            def build_page(count: int) -> OutputSeriesPage:
                labels = body["timesteps"][:count]
                return {
                    **source,
                    "type": declared.url_token,
                    "attribute": attribute,
                    "total": len(record.timesteps),
                    "offset": offset,
                    "next_offset": calculate_next_offset(
                        offset, len(labels), len(record.timesteps)
                    ),
                    "timesteps": labels,
                    "values": {
                        name: values[name][:count] for name in component_names if name in values
                    },
                    "missing_components": [name for name in component_names if name not in values],
                    "weights": {
                        name: _build_window_weights(held[offset : offset + len(labels)])
                        for name, held in weights.items()
                    },
                    "default_weights": [
                        name for name in weights if name not in model.snapshot_weightings
                    ],
                }

            return cap.build_result_within_cap(build_page, limit)

    @server.tool(annotations=READ_ONLY)
    def read_constraint_cells(
        project: str,
        network: str,
        version_id: str,
        name: str,
        fields: Annotated[list[CellField], Field(min_length=1)],
        component_type: str | None = None,
        component_names: Annotated[list[str], Field(max_length=MAX_NAMED_ROWS)] | None = None,
        only_binding: bool = False,
        limit: Annotated[int, Field(ge=1, le=MAX_TIMESTEP_PAGE)] = 100,
        offset: Annotated[int, Field(ge=0)] = 0,
    ) -> Annotated[CallToolResult, ConstraintCellsPage]:
        """Read the cells of one custom constraint that holds a row for each cell: its
        ``value``, ``slack``, ``dual`` or ``binding`` flag, for up to 20 rows, over one
        window of timesteps.

        A row is one component at one ``location``, such as a bus. Name the rows with
        ``component_type`` and ``component_names``, which get_results_summary answers
        under ``top_rows``; a constraint of 20 rows or fewer needs neither.
        ``only_binding`` keeps only the timesteps at which a row read binds, and
        ``offset`` then counts those.
        ``cells`` holds one list for each field, in the order of ``timesteps``, or null
        for a row that does not vary over time, whose ``totals`` hold its numbers. A
        ``binding`` cell is 1 where it binds. A dual is the price at its own cell: do
        not add duals up and call the sum a shadow price. The count of rows times the
        count of fields times ``limit`` has a cap, 3,000 unless the server sets another,
        and a refusal names the ``limit`` it permits.
        """
        with raise_refusals_as_tool_errors():
            owner = Project.get(project)
            record, source = _read_result_source(owner, network, version_id)
            filters = _build_row_filters(record, component_type, component_names)

            def read_values(kind: RunValueKind, *, is_over_time: bool) -> RunValueTable:
                return owner.read_run_values(
                    network,
                    RunValuesQuery(
                        kind=kind,
                        names=frozenset({name}),
                        filters=filters,
                        group_by=_list_row_keys(record.framework_name),
                        is_over_time=is_over_time,
                    ),
                    version_id=record.version.version_id,
                )

            row_count = len(read_values(RunValueKind.BINDING, is_over_time=False).groups)
            if row_count == 0:
                raise ConstraintHasNoCellsError(name)
            if row_count > MAX_NAMED_ROWS:
                raise TooManyConstraintRowsError(name, row_count, MAX_NAMED_ROWS)
            kinds = [RunValueKind(field) for field in dict.fromkeys(fields)]
            cap.validate_value_count(row_count * len(kinds), limit)
            tables = {kind: read_values(kind, is_over_time=True) for kind in kinds}
            binding = tables.get(RunValueKind.BINDING)
            if only_binding and binding is None:
                binding = read_values(RunValueKind.BINDING, is_over_time=True)
            first = next(iter(tables.values()))
            kept = _list_kept_timesteps(list(tables.values()), binding if only_binding else None)

            def build_page(count: int) -> ConstraintCellsPage:
                window = kept[offset : offset + count]
                return {
                    **source,
                    "constraint": name,
                    "total": len(kept),
                    "offset": offset,
                    "next_offset": calculate_next_offset(offset, len(window), len(kept)),
                    "timesteps": [first.timesteps[index] for index in window],
                    "timestep_indexes": window,
                    "rows": _list_constraint_rows(tables, window),
                }

            return cap.build_result_within_cap(build_page, limit)


def _read_result_source(
    owner: Project, network: str, version_id: str | None
) -> tuple[NetworkRecord, ResultSource]:
    current = owner.get_network_record(network).version.version_id
    if version_id is None:
        record = owner.get_results_record(network)
        reason = (
            "current_version"
            if record.version.version_id == current
            else "latest_successful_results"
        )
    else:
        record = owner.get_network_record(network, version_id=VersionId(version_id))
        if record.version.status is not NetworkStatus.SUCCEEDED:
            raise NetworkNotSolvedError(owner.name, network, record.version.status.value)
        reason = "explicit_version"
    version = record.version
    history = owner.list_versions(network)
    held, parent = (
        build_version_name(history, version_id)
        for version_id in (current, version.parent_version_id)
    )
    return record, {
        "project": owner.name,
        "name": network,
        **build_named_version(version, history),
        "current_version_id": str(current),
        "current_version_number": held.number,
        "current_version_title": held.title,
        "current_version_number_is_shared": held.number_is_shared,
        "input_version_id": None
        if version.parent_version_id is None
        else str(version.parent_version_id),
        "input_version_number": parent.number,
        "input_version_title": parent.title,
        "input_version_number_is_shared": parent.number_is_shared,
        "run_id": version.authoring_run_id,
        "selection_reason": reason,
    }


def _list_declared_types(record: NetworkRecord) -> list[ComponentType]:
    spellings = ComponentTypeSpellings.build_for_framework(record.framework_name)
    return sorted(
        (
            declared
            for name in record.component_counts
            if (declared := spellings.find_declared_type(name)) is not None
        ),
        key=lambda declared: declared.url_token,
    )


def _list_group_names(record: NetworkRecord) -> list[str]:
    tokens = [declared.url_token for declared in _list_declared_types(record)]
    return [CUSTOM_CONSTRAINTS, GLOBAL_CONSTRAINTS, *tokens]


def _get_group_name(record: NetworkRecord, group: str) -> str:
    names = _list_group_names(record)
    if group in names:
        return group
    spellings = ComponentTypeSpellings.build_for_framework(record.framework_name)
    declared = spellings.find_declared_type(group)
    if declared is None or declared.url_token not in names:
        raise McpError(f"{group!r} is not a group of this version; it holds {', '.join(names)}")
    return declared.url_token


def _read_results_model(
    owner: Project, network: str, record: NetworkRecord, types: Sequence[ComponentType]
) -> NetworkModel:
    """The version's constraints, metadata and weightings, beside one component at most."""
    selection = ComponentSelection(types[0].name, limit=1) if types else None
    return owner.get_network_no_series(
        network, version_id=record.version.version_id, components=selection
    ).results_model


def _build_group_reader(
    owner: Project, network: str, record: NetworkRecord, name_prefix: str
) -> Callable[[str, int, int], SummaryGroup]:
    version_id = record.version.version_id
    types = {declared.url_token: declared for declared in _list_declared_types(record)}
    constraints: dict[str, list[dict[str, Any]]] = {}

    def read_constraints() -> dict[str, list[dict[str, Any]]]:
        if not constraints:
            model = _read_results_model(owner, network, record, list(types.values()))
            constraints[CUSTOM_CONSTRAINTS] = _list_custom_constraints(
                owner, network, version_id, model
            )
            constraints[GLOBAL_CONSTRAINTS] = _list_global_constraints(model)
        return constraints

    def build(group: str, offset: int, count: int) -> SummaryGroup:
        if group in types:
            return _build_component_group(
                owner, network, version_id, types[group], name_prefix, offset, count
            )
        held = read_constraints()[group]
        rows = held[offset : offset + count]
        return {
            "group": group,
            "total": len(held),
            "offset": offset,
            "next_offset": calculate_next_offset(offset, len(rows), len(held)),
            "rows": rows,
        }

    return build


def _build_summary_of_first_pages(
    summary: ResultsSummary,
    build: Callable[[str, int, int], SummaryGroup],
    names: Sequence[str],
    limit: int,
    cap: ResponseCap,
) -> CallToolResult:
    """``summary`` with the first page of each group. Every group's total has its room
    first, and the rows then go back in, group by group, while the whole response fits
    its cap; a group left without rows answers its total alone."""
    pages = [build(name, 0, limit) for name in names]
    groups: list[SummaryGroup] = [
        {**page, "rows": [], "next_offset": 0 if page["total"] else None} for page in pages
    ]
    for position, page in enumerate(pages):
        with_rows = [*groups[:position], page, *groups[position + 1 :]]
        if calculate_response_bytes({**summary, "groups": with_rows}) <= cap.max_bytes:
            groups = with_rows
    filled: ResultsSummary = {**summary, "groups": groups}
    size = calculate_response_bytes(filled)
    if size > cap.max_bytes:
        raise ResponseTooLargeError(size, cap.max_bytes)
    return build_result(filled)


def _build_component_group(
    owner: Project,
    network: str,
    version_id: VersionId,
    declared: ComponentType,
    name_prefix: str,
    offset: int,
    count: int,
) -> SummaryGroup:
    page = owner.get_network_no_series(
        network,
        version_id=version_id,
        components=ComponentSelection(declared.name, name_prefix, count, offset),
    )
    assert page.component_total is not None  # a selected read always counts its matches
    token = declared.url_token
    names = [body["name"] for body in page.bodies]
    outputs: dict[str, dict[str, Any]] = {name: {} for name in names}
    lengths: dict[str, dict[str, int]] = {name: {} for name in names}
    if names:
        for key, parameters in build_run_result(page.results_model).result_parameters.items():
            for parameter in parameters:
                if parameter.value_kind is ValueKind.CONSTANT and parameter.values.size == 1:
                    outputs[key.name][parameter.attribute] = serialize_json_number(
                        float(parameter.values[0])
                    )
        index = owner.get_output_series_index(
            network, version_id=version_id, url_tokens=(token,), component_names=names
        )
        single_values = owner.read_single_value_outputs_as_stored(index)
        for attribute, by_component in single_values.get(token, {}).items():
            for component, value in by_component.items():
                outputs[component][attribute] = value
        for held in index.series:
            if held.length > 1:
                lengths[held.identity.component_name][held.identity.attribute] = held.length
    return {
        "group": token,
        "total": page.component_total,
        "offset": offset,
        "next_offset": calculate_next_offset(offset, len(names), page.component_total),
        "rows": [
            {"name": name, "outputs": outputs[name], "series_lengths": lengths[name]}
            for name in names
        ],
    }


def _list_custom_constraints(
    owner: Project, network: str, version_id: VersionId, model: NetworkModel
) -> list[dict[str, Any]]:
    one_row = {held.name: held for held in build_run_result(model).constraints}
    by_cell = _read_binding_counts(
        owner,
        network,
        version_id,
        model,
        [held.name for held in model.constraints if held.name not in one_row],
    )
    rows: list[dict[str, Any]] = []
    for constraint in model.constraints:
        row: dict[str, Any] = {"name": constraint.name, "expression": constraint.expression}
        held = one_row.get(constraint.name)
        if held is None:
            row.update(
                by_cell.get(
                    constraint.name, {"row_count": None, "binding_count": None, "top_rows": []}
                )
            )
        else:
            row.update(
                value=serialize_json_number(held.value),
                slack=serialize_json_number(held.slack),
                dual=serialize_json_number(held.dual),
                is_binding=held.binding,
            )
        rows.append(row)
    return rows


def _read_binding_counts(
    owner: Project,
    network: str,
    version_id: VersionId,
    model: NetworkModel,
    names: Sequence[str],
) -> dict[str, dict[str, Any]]:
    """Nothing for a warehouse that keeps no run values."""
    if not names:
        return {}
    try:
        table = owner.read_run_values(
            network,
            RunValuesQuery(
                kind=RunValueKind.BINDING,
                names=frozenset(names),
                group_by=_list_row_keys(model.framework_name),
                is_over_time=False,
            ),
            version_id=version_id,
        )
    except RunValuesNotKeptError:
        return {}
    by_name: dict[str, list[RunValueGroup]] = {}
    for group in table.groups:
        by_name.setdefault(group.name, []).append(group)
    return {
        name: {
            "row_count": len(groups),
            "binding_count": int(sum(group.total for group in groups)),
            "top_rows": [
                {**_build_row_identity(group), "binding_count": int(group.total)}
                for group in sorted(groups, key=lambda group: -group.total)[:TOP_ROW_COUNT]
            ],
        }
        for name, groups in by_name.items()
    }


def _list_global_constraints(model: NetworkModel) -> list[dict[str, Any]]:
    return [
        {
            "name": held.name,
            "value": serialize_json_number(held.value),
            "slack": serialize_json_number(held.slack),
            "dual": serialize_json_number(held.dual),
            "is_binding": held.binding,
            "is_applied": held.is_applied,
            "detail": held.detail,
        }
        for held in build_run_result(model).global_constraints
    ]


def _build_row_identity(group: RunValueGroup) -> dict[str, str | None]:
    component_type, component, *location = group.group
    return {
        "component_type": component_type,
        "component": component,
        "location": location[0] if location else None,
    }


def _list_row_keys(framework_name: str) -> tuple[str, ...]:
    location_key = get_framework_or_fallback(framework_name).location_key
    keys = (COMPONENT_TYPE_KEY, COMPONENT_KEY)
    return keys if location_key is None else (*keys, location_key)


def _build_row_filters(
    record: NetworkRecord, component_type: str | None, component_names: Sequence[str] | None
) -> Mapping[str, frozenset[str]]:
    if component_type is None:
        if component_names:
            raise McpError("component_names needs component_type, the type that holds them")
        return {}
    spellings = ComponentTypeSpellings.build_for_framework(record.framework_name)
    filters = {COMPONENT_TYPE_KEY: frozenset({get_declared_type(spellings, component_type).name})}
    if component_names:
        filters[COMPONENT_KEY] = frozenset(component_names)
    return filters


def _list_kept_timesteps(
    tables: Sequence[RunValueTable], binding: RunValueTable | None
) -> list[int]:
    """Every timestep, when a row of any of ``tables`` varies over time, or with
    ``binding`` only those at which one of its rows binds."""
    if all(group.values is None for table in tables for group in table.groups):
        return []
    if binding is None:
        return list(range(len(tables[0].timesteps)))
    return [
        index
        for index in range(len(binding.timesteps))
        if any(group.values is not None and group.values[index] == 1 for group in binding.groups)
    ]


def _list_constraint_rows(
    tables: Mapping[RunValueKind, RunValueTable], window: Sequence[int]
) -> list[ConstraintRow]:
    rows: dict[tuple[str | None, ...], ConstraintRow] = {}
    for kind, table in tables.items():
        for group in table.groups:
            row = rows.setdefault(
                group.group,
                {**_build_row_identity(group), "totals": {}, "cells": {}},  # type: ignore[typeddict-item]
            )
            row["totals"][kind.value] = serialize_json_number(group.total)  # type: ignore[assignment]
            row["cells"][kind.value] = (
                None
                if group.values is None
                else [serialize_json_number(group.values[index]) for index in window]  # type: ignore[misc]
            )
    return list(rows.values())


def _build_window_weights(window: Sequence[float]) -> float | list[float]:
    return window[0] if len(set(window)) == 1 else list(window)


def _as_extended_float(value: object) -> ExtendedFloat | None:
    if isinstance(value, bool):
        return None
    if isinstance(value, (int, float)):
        return serialize_json_number(float(value))  # type: ignore[return-value]
    return value if value in NON_FINITE_BY_SPELLING else None  # type: ignore[return-value]
