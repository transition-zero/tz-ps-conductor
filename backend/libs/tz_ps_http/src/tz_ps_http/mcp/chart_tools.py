from __future__ import annotations

from dataclasses import asdict
from typing import Annotated, Any, Literal, TypedDict

import anyio
from mcp.server import MCPServer
from mcp.server.apps import Apps, client_supports_apps
from mcp.server.mcpserver import Context
from mcp.types import CallToolResult
from pydantic import Field
from tz_ps_models import (
    TIME_KEY,
    Aggregate,
    ComponentSelection,
    GroupedValues,
    GroupLimit,
    NetworkRecord,
    OverTime,
    TimeWindow,
    ValueQuery,
)

from tz_ps_conductor import Project
from tz_ps_conductor.component_type_spellings import ComponentTypeSpellings
from tz_ps_conductor.dependencies import get_read_budget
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
_CARRIER = "Carrier"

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


class ChartCarrier(TypedDict):
    component_type: str
    name: str
    color: str | None
    nice_name: str | None


class ChartData(TypedDict):
    project: str
    name: str
    chart_type: str
    group_by: list[str]
    values: dict[str, Any]
    bucket_labels: list[str] | None
    carriers: list[ChartCarrier]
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
        version_id: str | None = None,
    ) -> Annotated[CallToolResult, ChartData]:
        """Show the user a chart of one formula of a network, as Conductor's Visualisation
        tab draws it, and answer the chart's numbers.

        ``expression`` is a formula of Conductor's expression language. An input is
        ``Type.attribute``, such as ``Generator.p_nom`` or ``Load.p_set``. A result of a
        solved version is a measure of a component type, such as ``supply(Generator)``,
        ``withdrawal(Load)``, ``optimal_capacity(Generator)``, ``capex(Generator)``,
        ``opex(Generator)`` or ``curtailment(Generator)``. Arithmetic is allowed:
        ``StorageUnit.p_nom * StorageUnit.max_hours``.

        ``group_by`` holds up to three keys, and their order decides the chart: the first
        is the x axis, the second the colour, the third one panel for each value. A key is
        ``time`` (first only), ``component``, ``component_type``, or an attribute such as
        ``carrier`` or ``bus``. Generation over the time horizon by carrier is
        ``supply(Generator)`` with ``group_by`` ``["time", "carrier"]`` and ``chart_type``
        ``stacked-area``; installed capacity by carrier is ``Generator.p_nom`` with
        ``["carrier"]`` and ``column``. A ``pie`` or ``treemap`` takes one key that is not
        ``time``, and draws one slice or tile for each of its groups.

        ``aggregate`` reduces the components of one group, and is ``sum``, ``mean``,
        ``max`` or ``min``. With ``time`` first, the period is cut into at most
        ``max_points`` buckets, each reduced by ``over_time`` (``sum`` or ``mean``), so a
        point is not a peak: a bucket of means hides the highest timestep in it. The buckets
        split the timesteps by count, so they cover unequal spans of time when the snapshot
        weightings differ. ``bucket_labels`` holds the timestep each bucket starts at.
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

        def read_plan() -> tuple[Project, NetworkRecord, PlannedValues]:
            held = as_version_id(version_id)
            by_time = bool(group_by) and group_by[0] == TIME_KEY
            if chart_type in _PART_OF_WHOLE and (len(group_by) != 1 or by_time):
                raise McpError(
                    f"a {chart_type} draws one part for each group of one key; send one "
                    "group_by key that is not time, or another chart_type"
                )
            owner = Project.get(project)
            record = owner.get_network_record(network, version_id=held)
            query = ValueQuery(
                expression=expression,
                group_by=tuple(group_by),
                aggregate=Aggregate(aggregate),
                over_time=over_time,
                time=_build_window(len(record.timesteps), max_points) if by_time else TimeWindow(),
                limits=_build_limits(group_by),
                split_by_sign=chart_type in _STACKED and aggregate == "sum",
            )
            planned = owner.read_value_plan(network, query, version_id=record.version.version_id)
            return owner, record, planned

        def build_chart(
            owner: Project, record: NetworkRecord, grouped: GroupedValues
        ) -> CallToolResult:
            data: ChartData = {
                "project": owner.name,
                "name": network,
                "chart_type": chart_type,
                "group_by": list(group_by),
                "values": _serialize_grouped_values(grouped),
                "bucket_labels": _list_bucket_labels(grouped, record.timesteps),
                "carriers": _list_carriers(owner, network, record.framework_name, grouped),
                "notes": _list_notes(grouped),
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
            owner, record, planned = await anyio.to_thread.run_sync(read_plan)
            # The chart is built under the read's bytes, because it holds every number again.
            return await get_read_budget().run_read(
                planned.reservation_bytes,
                lambda: build_chart(owner, record, owner.read_planned_values(planned)),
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


def _list_carriers(
    owner: Project, network: str, framework_name: str, grouped: GroupedValues
) -> list[ChartCarrier]:
    """Each carrier's own colour and display name, which the view cannot read itself."""
    if not any(key.by == "carrier" for key in grouped.keys):
        return []
    spellings = ComponentTypeSpellings.build_for_framework(framework_name)
    if spellings.find_declared_type(_CARRIER) is None:
        return []
    page = owner.get_network_no_series(
        network, version_id=grouped.version_id, components=ComponentSelection(_CARRIER)
    )
    return [
        {
            "component_type": _CARRIER,
            "name": body["name"],
            "color": _find_text(body, "color"),
            "nice_name": _find_text(body, "nice_name"),
        }
        for body in page.bodies
    ]


def _list_notes(grouped: GroupedValues) -> list[str]:
    return [
        f"no component holds a value of {key.by!r}, so it gives one group; group by "
        "another key to split the values"
        for key in grouped.keys
        if key.values == (None,)
    ]


def _find_text(body: dict[str, Any], attribute: str) -> str | None:
    value = body.get(attribute)
    return value if isinstance(value, str) and value else None
