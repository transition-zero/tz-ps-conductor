from __future__ import annotations

import hashlib
from typing import Annotated, Any, TypedDict

from mcp.server import MCPServer
from mcp.server.apps import Apps, ResourceCsp, client_supports_apps
from mcp.server.mcpserver import Context
from mcp.types import CallToolResult
from tz_ps_models import NetworkMap, SeriesAggregate, TypeColumns
from tz_ps_models.framework import get_framework_or_fallback

from tz_ps_conductor import Project
from tz_ps_conductor.component_columns import (
    ColumnsRequest,
    ColumnValue,
    ComponentColumns,
    validate_request,
)
from tz_ps_conductor.component_type_spellings import ComponentTypeSpellings
from tz_ps_http.column_bodies import build_columns_body
from tz_ps_http.mcp.errors import McpError, ResponseTooLargeError
from tz_ps_http.mcp.tool_support import (
    READ_ONLY,
    ResponseCap,
    as_version_id,
    raise_refusals_as_tool_errors,
)

MAP_COLUMNS_META_KEY = "tz-ps-conductor/map-columns"
"""Where the answer holds the columns the view draws. A client gives a result's ``_meta``
to the view and not to the model, so the columns cost the model nothing."""
# The host of BASEMAP_STYLE in frontend/src/features/map/constants.ts. A view may reach
# only the hosts its resource names.
_BASEMAP_HOST = "https://tiles.openfreemap.org"


class MapSummary(TypedDict):
    project: str
    name: str
    version_id: str
    counts: dict[str, int]
    placed_type: str
    unplaced: list[str]
    unplaced_total: int
    client_shows_view: bool


def build_map_view_uri(view_html: str) -> str:
    """A client keeps a view's HTML under its URI, so the URI names the build: a client
    that drew an older build reads the new one."""
    digest = hashlib.sha256(view_html.encode()).hexdigest()[:8]
    return f"ui://conductor/map-{digest}.html"


def add_map_view(apps: Apps, view_html: str) -> None:
    host = [_BASEMAP_HOST]
    apps.add_html_resource(
        build_map_view_uri(view_html),
        view_html,
        name="Conductor map",
        description="Draws the network of show_map as Conductor's Map tab does.",
        csp=ResourceCsp(connect_domains=host, resource_domains=host),
        prefers_border=True,
    )


def add_map_tools(server: MCPServer, cap: ResponseCap, *, view_uri: str | None) -> None:
    """``view_uri`` None is a server that holds no view file: the same tool, with no view
    and no columns."""

    @server.tool(
        annotations=READ_ONLY,
        meta=None if view_uri is None else {"ui": {"resourceUri": view_uri}},
    )
    def show_map(
        project: str, network: str, ctx: Context, version_id: str | None = None
    ) -> Annotated[CallToolResult, MapSummary]:
        """Show the user a map of a network, as the Map tab of Conductor's UI draws it,
        and answer what the map holds.

        The map draws the network's components where they are, and no result of a
        solve. ``version_id`` omitted reads the current version. A network of a
        framework that declares no map is refused.

        ``counts`` holds how many components of each type the map reads. ``unplaced``
        names the components of ``placed_type`` that hold no longitude and latitude in
        degrees: the map draws none of them. ``unplaced_total`` counts them all, and
        ``unplaced`` holds the first of them when the answer cannot hold every name.
        When ``unplaced_total`` is not 0, tell the user how many components the map
        leaves out and name them, at most ten unless the user asks for all.

        One call draws one map, and the map shows in the chat at the place of the
        call. So write the text that introduces the map, then make the call, then write
        what the map shows. Make each call on its own, never several in one batch or
        script.

        ``client_shows_view`` true means the user sees the map: say in a sentence or two
        what it shows. False means the client declared no view, so the user sees no map:
        say so, give the counts, and tell the user that the Map tab of the network in
        Conductor's UI draws the map. Never draw a map of your own, as an image or as
        text characters.

        This tool writes no file, and no tool gives a link that opens the Map tab.
        """
        with raise_refusals_as_tool_errors():
            owner = Project.get(project)
            record = owner.get_network_record(network, version_id=as_version_id(version_id))
            declared = get_framework_or_fallback(record.framework_name).network_map
            if declared is None:
                raise McpError(
                    f"the framework {record.framework_name!r} declares no map, so no tool "
                    "draws one of its networks"
                )
            spellings = ComponentTypeSpellings.build_for_framework(record.framework_name)
            request = _build_request(declared, spellings)
            validate_request(request, spellings)
            columns = owner.read_component_columns(
                network, request, version_id=record.version.version_id
            )
            unplaced = _list_unplaced(columns, declared, spellings)
            facts = {
                "project": owner.name,
                "name": network,
                "version_id": str(columns.version_id),
                "counts": {section.url_token: section.total for section in columns.sections},
                "placed_type": spellings.get_declared_type(declared.placed_type).url_token,
                "unplaced_total": len(unplaced),
                "client_shows_view": view_uri is not None and client_supports_apps(ctx),
            }

            def build_summary(count: int) -> dict[str, Any]:
                return {**facts, "unplaced": unplaced[:count]}

            try:
                result = cap.build_result_within_cap(build_summary, len(unplaced))
            except ResponseTooLargeError:
                # The cap never tries a page of no rows, and a summary that names no
                # component still counts them.
                result = cap.build_result_within_cap(build_summary, 0)
        if view_uri is None:
            return result
        body = build_columns_body(columns, request, spellings)
        return result.model_copy(
            update={"meta": {MAP_COLUMNS_META_KEY: body.model_dump(mode="json")}}
        )


def _build_request(declared: NetworkMap, spellings: ComponentTypeSpellings) -> ColumnsRequest:
    types = []
    for layer in declared.layers:
        families = spellings.get_declared_type(layer.component_type).port_families
        types.append(
            TypeColumns(
                layer.component_type,
                frozenset(layer.attributes),
                frozenset(
                    family.pattern for family in families if family.name in layer.port_families
                ),
            )
        )
    # The mean, because a map draws one number for an attribute a component holds as a
    # series.
    return ColumnsRequest(tuple(types), aggregates=(SeriesAggregate.MEAN,))


def _list_unplaced(
    columns: ComponentColumns, declared: NetworkMap, spellings: ComponentTypeSpellings
) -> list[str]:
    placed_type = spellings.get_declared_type(declared.placed_type)
    section = next(
        (held for held in columns.sections if held.url_token == placed_type.url_token), None
    )
    if section is None:
        return []

    def find_number(attribute: str, index: int) -> float | None:
        held: ColumnValue = section.columns[attribute][index]
        return held if isinstance(held, int | float) and not isinstance(held, bool) else None

    return [
        name
        for index, name in enumerate(section.names)
        if not declared.is_placed(
            find_number(declared.longitude_attribute, index),
            find_number(declared.latitude_attribute, index),
        )
    ]
