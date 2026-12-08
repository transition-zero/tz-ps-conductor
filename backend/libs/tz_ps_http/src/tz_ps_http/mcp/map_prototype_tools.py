"""PROTOTYPE, delete me. It answers one question: can an MCP Apps view in Claude Code draw
the Map tab's map? Nothing here is a design. The view is the file that
frontend/vite.mcp-map-prototype.config.ts builds, and the view's findings go to the
file that TZ_PS_MAP_PROTOTYPE_REPORT names."""

from __future__ import annotations

import hashlib
import json
import os
from collections.abc import Mapping, Sequence
from datetime import UTC, datetime
from pathlib import Path
from typing import Any

from mcp.server import MCPServer
from mcp.server.apps import APP_MIME_TYPE, Apps, ResourceCsp
from mcp.server.mcpserver.exceptions import ToolError
from mcp.server.mcpserver.resources import TextResource
from mcp.types import CallToolResult, TextContent
from tz_ps_models import (
    ComponentType,
    SeriesAggregate,
    SeriesIdentity,
    TypeColumns,
    UnknownAttributeError,
    UnknownComponentTypeError,
)

from tz_ps_conductor import Project
from tz_ps_conductor.component_columns import ColumnsRequest, validate_request
from tz_ps_conductor.component_type_spellings import ComponentTypeSpellings
from tz_ps_http.mcp.tool_support import READ_ONLY, as_version_id, raise_refusals_as_tool_errors

# Where frontend/vite.mcp-map-prototype.config.ts writes the view. Only a checkout has
# this path: an installed wheel has no checkout above it.
_VIEW_PATH = Path(__file__).parents[6] / ".context/mcp-map-prototype/mcp-map-prototype.html"
_VIEW_NOT_BUILT = (
    f"The map view is not built: {_VIEW_PATH} is not a file. Run `pnpm exec vite build "
    "--config vite.mcp-map-prototype.config.ts` in frontend/, then start the server again."
)
_REPORT_VARIABLE = "TZ_PS_MAP_PROTOTYPE_REPORT"
_TILE_HOST = "https://tiles.openfreemap.org"
COLUMNS_META_KEY = "tz-ps-conductor/map-columns"
# A copy of MAP_LAYERS in frontend/src/features/map/map-reads.ts.
_MAP_ATTRIBUTES = {
    "buses": ["x", "y", "v_nom", "carrier"],
    "lines": ["s_nom", "length", "bus0", "bus1"],
    "transformers": ["s_nom", "bus0", "bus1"],
    "links": ["p_nom", "bus0", "bus1", "carrier"],
    "generators": ["p_nom", "bus", "carrier"],
    "loads": ["p_set", "bus"],
    "storage_units": ["p_nom", "bus", "carrier"],
    "stores": ["e_nom", "bus", "carrier"],
    "carriers": ["color", "nice_name"],
}


def _read_columns(
    project: str,
    network: str,
    version_id: str | None,
    tokens: list[str],
    attributes: list[str],
    families: list[str],
    aggregates: list[SeriesAggregate],
) -> dict[str, Any]:
    from tz_ps_http import schemas  # noqa: PLC0415

    owner = Project.get(project)
    record = owner.get_network_record(network, version_id=as_version_id(version_id))
    spellings = ComponentTypeSpellings.build_for_framework(record.framework_name)
    request = ColumnsRequest(
        _build_type_columns(tokens, attributes, families, spellings),
        aggregates=tuple(dict.fromkeys(aggregates)),
        limit=None,
        offset=0,
    )
    validate_request(request, spellings)
    columns = owner.read_component_columns(network, request, version_id=record.version.version_id)
    body = schemas.ComponentColumns(
        version_id=columns.version_id,
        types={
            section.url_token: schemas.ComponentTypeColumns(
                name=list(section.names), columns=dict(section.columns), total=section.total
            )
            for section in columns.sections
        },
        limit=None,
        offset=0,
        aggregates=_build_aggregates_body(columns.aggregates, spellings),
    )
    return body.model_dump(mode="json")


# Copies of the helpers in tz_ps_http.routes: the MCP server may not import the routes.
def _build_type_columns(
    tokens: Sequence[str],
    attributes: Sequence[str],
    families: Sequence[str],
    spellings: ComponentTypeSpellings,
) -> tuple[TypeColumns, ...]:
    declared = {token: spellings.get_component_type_by_url_token(token) for token in tokens}
    named_attributes = {token: set[str]() for token in tokens}
    named_patterns = {token: set[str]() for token in tokens}
    for value in attributes:
        token, field = _parse_qualified_name(value, declared)
        named_attributes[token].add(field)
    for value in families:
        token, field = _parse_qualified_name(value, declared)
        named_patterns[token].add(_get_port_pattern(declared[token], field))
    return tuple(
        TypeColumns(
            declared[token].name,
            frozenset(named_attributes[token]),
            frozenset(named_patterns[token]),
        )
        for token in declared
    )


def _parse_qualified_name(value: str, declared: Mapping[str, ComponentType]) -> tuple[str, str]:
    token, _, field = value.partition(".")
    if not field or token not in declared:
        raise UnknownComponentTypeError(
            f"{value!r} must name a type this read answers and a field of it, as 'buses.x' does"
        )
    return token, field


def _get_port_pattern(component_type: ComponentType, family: str) -> str:
    found = next(
        (declared for declared in component_type.port_families if declared.name == family),
        None,
    )
    if found is None:
        raise UnknownAttributeError(f"{component_type.name} has no port family {family!r}")
    return found.pattern


def _build_aggregates_body(
    aggregates: Mapping[SeriesIdentity, Mapping[SeriesAggregate, float | None]],
    spellings: ComponentTypeSpellings,
) -> dict[str, dict[str, dict[str, dict[str, float | None]]]]:
    body: dict[str, dict[str, dict[str, dict[str, float | None]]]] = {}
    for identity, found in aggregates.items():
        declared = spellings.find_declared_type(identity.component_type)
        if declared is None:
            continue
        for aggregate, value in found.items():
            by_type = body.setdefault(aggregate.value, {}).setdefault(declared.url_token, {})
            by_type.setdefault(identity.attribute, {})[identity.component_name] = value
    return body


def _build_view_uri() -> str:
    """The client keeps a view's HTML under its URI, so a new build needs a new URI."""
    digest = hashlib.sha256(_VIEW_PATH.read_bytes()).hexdigest()[:8]
    return f"ui://conductor/map-prototype-{digest}.html"


_OLD_VIEW_URI = "ui://conductor/map-prototype.html"


def _log(event: str, **facts: Any) -> None:
    path = os.environ.get(_REPORT_VARIABLE)
    if not path:
        return
    line = {"at": datetime.now(UTC).isoformat(), "event": event, **facts}
    with Path(path).open("a", encoding="utf-8") as file:
        file.write(json.dumps(line) + "\n")


class _LoggedView(TextResource):
    async def read(self) -> str:
        _log("view read", uri=str(self.uri))
        return await super().read()


def add_map_prototype_view(apps: Apps | None) -> Apps | None:
    if not _VIEW_PATH.is_file():
        return apps
    apps = apps or Apps()
    csp = ResourceCsp(connect_domains=[_TILE_HOST], resource_domains=[_TILE_HOST])
    # The old URI too, to see which one the client reads.
    for uri in (_build_view_uri(), _OLD_VIEW_URI):
        apps.add_resource(
            _LoggedView(
                uri=uri,
                name=f"Conductor map prototype {uri}",
                mime_type=APP_MIME_TYPE,
                meta={
                    "ui": {
                        "csp": csp.model_dump(by_alias=True, exclude_none=True),
                        "prefersBorder": True,
                    }
                },
                text=_VIEW_PATH.read_text(encoding="utf-8"),
            )
        )
    return apps


def add_map_prototype_tools(server: MCPServer) -> None:
    if not _VIEW_PATH.is_file():

        @server.tool(name="show_map_prototype", annotations=READ_ONLY)
        def show_view_not_built() -> None:
            """PROTOTYPE. Show the map view."""
            raise ToolError(_VIEW_NOT_BUILT)

        return

    uri = _build_view_uri()
    new_name = "show_map_prototype_" + uri.rsplit("-", 1)[1].removesuffix(".html")

    # Two names for one tool: the first name the client saw, and a name of this build.
    @server.tool(name=new_name, annotations=READ_ONLY, meta={"ui": {"resourceUri": uri}})
    @server.tool(
        name="show_map_prototype", annotations=READ_ONLY, meta={"ui": {"resourceUri": uri}}
    )
    def show_map_prototype(
        project: str | None = None, network: str | None = None, version_id: str | None = None
    ) -> CallToolResult:
        """PROTOTYPE. Show the map view. With no project and network, the view draws a
        fixed network. With both, the answer holds a summary for the model, and the
        network's columns for the view alone, in ``_meta``."""
        _log("show_map_prototype called", project=project, network=network)
        summary: dict[str, Any] = {
            "prototype": True,
            "project": project,
            "name": network,
            "version_id": version_id,
        }
        meta: dict[str, Any] | None = None
        if project and network:
            with raise_refusals_as_tool_errors():
                columns = _read_columns(
                    project,
                    network,
                    version_id,
                    list(_MAP_ATTRIBUTES),
                    [
                        f"{token}.{name}"
                        for token, names in _MAP_ATTRIBUTES.items()
                        for name in names
                    ],
                    ["links.bus"],
                    [SeriesAggregate.MEAN],
                )
            summary["version_id"] = columns["version_id"]
            summary["counts"] = {token: held["total"] for token, held in columns["types"].items()}
            meta = {COLUMNS_META_KEY: columns}
        return CallToolResult(
            content=[TextContent(type="text", text=json.dumps(summary))],
            structured_content=summary,
            _meta=meta,
        )

    @server.tool(annotations=READ_ONLY)
    def read_map_columns_prototype(
        project: str,
        network: str,
        type: list[str],  # noqa: A002
        attribute: list[str],
        port_family: list[str],
        aggregate: list[SeriesAggregate],
        version_id: str | None = None,
    ) -> dict[str, Any]:
        """PROTOTYPE. The view calls this: the body of GET components:columns."""
        with raise_refusals_as_tool_errors():
            return _read_columns(
                project, network, version_id, type, attribute, port_family, aggregate
            )

    @server.tool()
    def report_map_probe(report: dict[str, Any]) -> dict[str, Any]:
        """PROTOTYPE. The view calls this with what it measured in the client."""
        target = Path(os.environ.get(_REPORT_VARIABLE) or _VIEW_PATH.with_suffix(".report.jsonl"))
        line = {"at": datetime.now(UTC).isoformat(), **report}
        with target.open("a", encoding="utf-8") as file:
            file.write(json.dumps(line) + "\n")
        return {"saved": True}
