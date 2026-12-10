from __future__ import annotations

from collections.abc import Callable, Sequence
from dataclasses import asdict, replace
from typing import Annotated, Any, Literal, NamedTuple, TypedDict, TypeVar, get_args

import anyio
import numpy as np
import numpy.typing as npt
from mcp.server import MCPServer
from mcp.server.apps import Apps, client_supports_apps
from mcp.server.mcpserver import Context
from mcp.types import CallToolResult
from pydantic import Field
from tz_ps_models import (
    TIME_KEY,
    Aggregate,
    ComponentSelection,
    FilterCondition,
    FilterOperator,
    Framework,
    GroupedValues,
    GroupKey,
    GroupLimit,
    NetworkRecord,
    NumberRow,
    OverTime,
    PanelQuery,
    TimeWindow,
    ValueFilter,
    ValueQuery,
    ViewPreset,
    query_body,
)
from tz_ps_models.framework import get_framework_or_fallback

from tz_ps_conductor import Project
from tz_ps_conductor.dependencies import get_read_budget
from tz_ps_conductor.errors import QueryTooLargeError
from tz_ps_conductor.value_queries import PlannedValues
from tz_ps_http import schemas
from tz_ps_http.mcp.errors import McpError
from tz_ps_http.mcp.tool_support import (
    READ_ONLY,
    ResponseCap,
    as_version_id,
    build_result,
    calculate_response_bytes,
    raise_refusals_as_tool_errors,
)

CHART_VIEW_URI = "ui://conductor/chart.html"
MAX_POINTS = 500
# The frontend's own limits (features/visualisation/constants.ts).
_X_LIMIT = 100
_FACET_LIMIT = 12
_STACKED = frozenset({"stacked-column", "stacked-area", "stacked-line"})
_PART_OF_WHOLE = frozenset({"pie", "treemap"})
_EXAMPLES = 10

ChartType = Literal[
    "column",
    "stacked-column",
    "bar",
    "line",
    "area",
    "stacked-area",
    "stacked-line",
    "pie",
    "treemap",
]
# Every Aggregate but count, which no chart draws.
ChartAggregate = Literal["sum", "mean", "max", "min"]


_Tool = TypeVar("_Tool", bound=Callable[..., Any])


class ChartLook(TypedDict):
    key: str
    name: str
    color: str | None
    label: str | None


_GroupNames = tuple[str | None, ...]
_Maxima = dict[_GroupNames, list[float | None]]


class _ChartPlan(NamedTuple):
    owner: Project
    record: NetworkRecord
    planned: PlannedValues
    maxima: PlannedValues | None = None
    """The same query with a number for each timestep, where ``planned`` holds buckets."""
    unread_maxima: str | None = None


class ChartData(TypedDict):
    project: str
    name: str
    chart_type: str
    group_by: list[str]
    values: dict[str, Any]
    bucket_labels: list[str] | None
    bucket_maxima: list[list[float | None]] | None
    looks: list[ChartLook]
    notes: list[str]
    client_shows_view: bool


def build_chart_apps(view_html: str) -> Apps:
    """Holds the view alone. The tool is on the server, where ``add_chart_tools`` binds it
    to ``CHART_VIEW_URI``."""
    apps = Apps()
    apps.add_html_resource(
        CHART_VIEW_URI,
        view_html,
        name="Conductor chart",
        description="Draws the answer of show_chart as Conductor's Visualisation tab does.",
        prefers_border=True,
    )
    return apps


def add_chart_tools(server: MCPServer, cap: ResponseCap, *, has_view: bool) -> None:
    """``has_view`` False is a server that holds no view file: the same tool, with no view."""

    @server.tool(
        annotations=READ_ONLY,
        meta={"ui": {"resourceUri": CHART_VIEW_URI}} if has_view else None,
    )
    @_add_expression_description
    async def show_chart(
        project: str,
        network: str,
        expression: str,
        chart_type: ChartType,
        ctx: Context,
        group_by: Annotated[list[str], Field(max_length=3)] = [],  # noqa: B006
        aggregate: ChartAggregate = "sum",
        over_time: OverTime | None = None,
        max_points: Annotated[int, Field(ge=1, le=MAX_POINTS)] = 120,
        filter: query_body.ValueFilter | None = None,  # noqa: A002
        version_id: str | None = None,
    ) -> Annotated[CallToolResult, ChartData]:
        """Show the user a chart of one formula of a network, as Conductor's Visualisation
        tab draws it, and answer the chart's numbers.

        ``expression`` is a formula of Conductor's expression language. An input is
        ``Type.attribute``. A result of a solved version is a measure of a component type,
        ``measure(Type)``, or an output attribute. Arithmetic is allowed, such as
        ``Type.attribute * Type.other``. The description of ``expression`` lists each
        framework's measures and example charts.

        ``group_by`` holds up to three keys, and their order decides the chart: the first
        is the x axis, the second the colour, the third one panel for each value. A key is
        ``time`` (first only), ``component``, ``component_type``, or an attribute of the
        components. A quantity over time split by an attribute is ``["time", attribute]``
        and ``stacked-area``; a total split by one is ``[attribute]`` and ``column``. A
        ``pie`` or ``treemap`` takes one key that is not ``time``, and draws one slice or
        tile for each of its groups.

        ``aggregate`` reduces the components of one group, and is ``sum``, ``mean``,
        ``max`` or ``min``. With ``time`` first, the period is cut into at most
        ``max_points`` buckets, each reduced by ``over_time`` (``sum`` or ``mean``), so a
        point is not a peak: a bucket of means hides the highest timestep in it. The buckets
        split the timesteps by count, so they cover unequal spans of time when the snapshot
        weightings differ. ``bucket_labels`` holds the timestep each bucket starts at.
        ``bucket_maxima`` holds, for each series of ``values`` in order, the highest value
        its group takes at one timestep of each bucket: read a peak there. The groups
        reach their maxima at different timesteps, so never add them; for the peak of a
        total, chart the total with ``time`` as the only key.

        ``filter`` keeps only the components of its ``component_type`` that meet its
        ``conditions``, every one of them, or any one where ``match`` is ``any``; every
        other type the formula reads stays whole. A condition is a ``key``, an
        ``operator`` and ``values``. The key is an attribute of the type, or an attribute
        of a component that one of its attributes names, written with a dot between the
        two. A text or yes/no key takes ``in`` or ``not in`` and one value or more; a
        number key takes a comparison and one number, written as text.

        ``version_id`` omitted reads the current version; a formula that reads a result
        needs a solved version, which get_results_summary names.

        ``notes`` holds what the user must know to read the chart, such as a key that no
        component holds a value of. Tell the user each one.

        One call draws one chart, and the chart shows in the chat at the place of the
        call. So build a reply of several charts in this order: the text that introduces
        a chart, the call, the text that explains what the chart shows, then the next
        chart in the same way. Make each call on its own, never several in one batch or
        script, and do not make every call first and write all the text after.

        ``client_shows_view`` true means the user sees the chart: say in a sentence or
        two what it shows, and do not repeat it as a table, an image or a chart of text
        characters. False means the client declared no view, so the user sees no chart:
        write the numbers as a table. Never draw a chart of text characters.

        This tool writes no file, and no tool writes one chart as an image or as CSV:
        export_results writes the whole solved network. No tool gives a link that opens
        a chart in Conductor's UI, and the UI does not hold the charts this tool draws.
        When the user asks for a chart file or for a link, say so. The user can make the
        chart in the Visualisation tab of the network in Conductor's UI, which exports
        a chart as PNG, SVG or CSV. A file you write yourself from this answer holds a
        bucketed period's buckets, not every timestep, and only the largest groups of a
        limited key: say so.
        """

        def read_plan() -> _ChartPlan:
            held = as_version_id(version_id)
            by_time = bool(group_by) and group_by[0] == TIME_KEY
            if chart_type in _PART_OF_WHOLE and (len(group_by) != 1 or by_time):
                raise McpError(
                    f"a {chart_type} draws one part for each group of one key; send one "
                    "group_by key that is not time, or another chart_type"
                )
            owner = Project.get(project)
            record = owner.get_network_record(network, version_id=held)
            if (
                filter is not None
                and not Framework.get(record.framework_name).supports_chart_filters
            ):
                raise McpError(f"{record.framework_name} does not support chart filters.")
            query = ValueQuery(
                expression=expression,
                group_by=tuple(group_by),
                aggregate=Aggregate(aggregate),
                over_time=over_time,
                time=_build_window(len(record.timesteps), max_points) if by_time else TimeWindow(),
                limits=_build_limits(group_by),
                split_by_sign=chart_type in _STACKED and aggregate == "sum",
                filter=None if filter is None else _build_filter(filter),
            )
            version = record.version.version_id
            planned = owner.read_value_plan(network, query, version_id=version)
            if query.time.bucket_starts is None:
                return _ChartPlan(owner, record, planned)
            every_timestep = replace(
                query, over_time=None, time=TimeWindow(), limits={}, split_by_sign=False
            )
            try:
                maxima = owner.read_value_plan(network, every_timestep, version_id=version)
            except QueryTooLargeError as refusal:
                return _ChartPlan(owner, record, planned, unread_maxima=str(refusal))
            return _ChartPlan(owner, record, planned, maxima)

        def build_chart(plan: _ChartPlan, maxima: _Maxima | None) -> CallToolResult:
            owner, record = plan.owner, plan.record
            grouped = owner.read_planned_values(plan.planned)
            data: ChartData = {
                "project": owner.name,
                "name": network,
                "chart_type": chart_type,
                "group_by": list(group_by),
                "values": _serialize_grouped_values(grouped),
                "bucket_labels": _list_bucket_labels(grouped, record.timesteps),
                "bucket_maxima": None if maxima is None else _list_maxima(grouped, maxima),
                "looks": _list_looks(owner, network, record.framework_name, grouped),
                "notes": _list_notes(grouped, plan.unread_maxima),
                "client_shows_view": has_view and client_supports_apps(ctx),
            }
            size = calculate_response_bytes(data)
            if size > cap.max_bytes:
                raise McpError(
                    f"the chart's numbers are {size} bytes, over the {cap.max_bytes} a "
                    "response may hold; send a smaller max_points or fewer group_by keys"
                )
            return build_result(data)

        # Async, so the chart waits for its read's bytes holding no thread.
        with raise_refusals_as_tool_errors():
            plan = await anyio.to_thread.run_sync(read_plan)
            budget = get_read_budget()
            maxima = None
            if plan.maxima is not None:
                # Reduced under the read's bytes, so no number of a timestep outlives them.
                try:
                    maxima = await budget.run_read(
                        plan.maxima.reservation_bytes, lambda: _read_bucket_maxima(plan)
                    )
                except QueryTooLargeError as refusal:
                    plan = plan._replace(unread_maxima=str(refusal))
            # The chart is built under the read's bytes, because it holds every number again.
            return await budget.run_read(
                plan.planned.reservation_bytes, lambda: build_chart(plan, maxima)
            )


def _add_expression_description(tool: _Tool) -> _Tool:
    # The module's string annotations resolve against its globals, which cannot hold what
    # the registered frameworks declare.
    tool.__annotations__["expression"] = Annotated[
        str, Field(description=_build_expression_description())
    ]
    return tool


def _build_expression_description() -> str:
    by_framework = [
        f"{framework.name}: {'; '.join(parts)}."
        for framework in Framework.list_frameworks()
        if (parts := _list_chart_words(framework))
    ]
    return " ".join(["A formula over the network's own component types.", *by_framework])


def _list_chart_words(framework: Framework) -> list[str]:
    words: list[str] = []
    measures = [
        *(measure.name for measure in framework.measures),
        *(built_in.name for built_in in framework.built_ins),
    ]
    if measures:
        words.append(f"measures {', '.join(measures)}")
    charts = [
        _build_example(preset) for preset in framework.view_presets if _can_show(preset.query)
    ]
    return [*words, *charts[:_EXAMPLES]]


def _can_show(query: PanelQuery) -> bool:
    return bool(
        query.expression
        and query.group_by
        and query.filter is None
        and query.aggregate in get_args(ChartAggregate)
    )


def _build_example(preset: ViewPreset) -> str:
    query = preset.query
    over_time = "" if query.over_time is None else f", over_time {query.over_time}"
    return (
        f"{preset.title} = {query.aggregate} of {query.expression} "
        f"by {', '.join(query.group_by)}{over_time}"
    )


def _build_filter(sent: query_body.ValueFilter) -> ValueFilter:
    return ValueFilter(
        sent.component_type,
        sent.match,
        tuple(
            FilterCondition(held.key, FilterOperator(held.operator), tuple(held.values))
            for held in sent.conditions
        ),
    )


def _build_window(timestep_count: int, max_points: int) -> TimeWindow:
    if timestep_count <= max_points:
        return TimeWindow()
    starts = sorted({index * timestep_count // max_points for index in range(max_points)})
    return TimeWindow(0, None, tuple(starts))


def _build_limits(group_by: list[str]) -> dict[str, GroupLimit]:
    # As valueQuery in the frontend: the colour key takes no limit, after time or not.
    limits: dict[str, GroupLimit] = {}
    if group_by and group_by[0] != TIME_KEY:
        limits[group_by[0]] = GroupLimit(_X_LIMIT)
    if len(group_by) == 3:
        limits[group_by[2]] = GroupLimit(_FACET_LIMIT)
    return limits


def _serialize_grouped_values(grouped: GroupedValues) -> dict[str, Any]:
    return schemas.GroupedValues.model_validate(asdict(grouped)).model_dump(mode="json")


def _list_bucket_labels(grouped: GroupedValues, timesteps: tuple[str, ...]) -> list[str] | None:
    if grouped.time is None or grouped.time.starts is None:
        return None
    return [timesteps[index] for index in grouped.time.starts]


def _read_bucket_maxima(plan: _ChartPlan) -> _Maxima:
    assert plan.maxima is not None
    starts = plan.planned.query.time.bucket_starts
    assert starts is not None
    buckets = np.asarray(starts, dtype=np.int64)
    whole = plan.owner.read_planned_values(plan.maxima)
    maxima: _Maxima = {}
    for series in whole.series:
        with np.errstate(all="ignore"):
            highest = np.fmax.reduceat(_as_numbers(series.values), buckets)
        maxima[_list_group_names(whole.keys, series.groups)] = [
            number if np.isfinite(number) else None for number in highest.tolist()
        ]
    return maxima


def _as_numbers(row: Sequence[float | None]) -> npt.NDArray[np.float64]:
    if isinstance(row, NumberRow):
        return np.where(row.held, row.numbers, np.nan)
    return np.asarray([np.nan if number is None else number for number in row], dtype=np.float64)


def _list_maxima(grouped: GroupedValues, maxima: _Maxima) -> list[list[float | None]]:
    bucket_count = len(grouped.time.starts or ()) if grouped.time is not None else 0
    return [
        maxima.get(_list_group_names(grouped.keys, series.groups), [None] * bucket_count)
        for series in grouped.series
    ]


def _list_group_names(keys: tuple[GroupKey, ...], groups: tuple[int, ...]) -> _GroupNames:
    return tuple(key.values[code] for key, code in zip(keys, groups, strict=True))


def _list_looks(
    owner: Project, network: str, framework_name: str, grouped: GroupedValues
) -> list[ChartLook]:
    """Each group's own colour and label, which the view cannot read itself."""
    declared = get_framework_or_fallback(framework_name).group_looks
    looks: list[ChartLook] = []
    for key in grouped.keys:
        look = declared.get(key.by)
        names = frozenset(value for value in key.values if value is not None)
        if look is None or not names:
            continue
        page = owner.get_network_no_series(
            network,
            version_id=grouped.version_id,
            components=ComponentSelection(look.component_type, names=names),
        )
        looks.extend(
            {
                "key": key.by,
                "name": body["name"],
                "color": _find_text(body, look.color_attribute),
                "label": _find_text(body, look.label_attribute),
            }
            for body in page.bodies
        )
    return looks


def _list_notes(grouped: GroupedValues, unread_maxima: str | None) -> list[str]:
    notes = [
        f"no component holds a value of {key.by!r}, so it gives one group; group by "
        "another key to split the values"
        for key in grouped.keys
        if key.values == (None,)
    ]
    if unread_maxima is not None:
        notes.append(f"the highest timestep of each bucket was not read: {unread_maxima}")
    return notes


def _find_text(body: dict[str, Any], attribute: str) -> str | None:
    value = body.get(attribute)
    return value if isinstance(value, str) and value else None
