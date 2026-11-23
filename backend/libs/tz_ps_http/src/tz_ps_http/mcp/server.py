"""The tools call ``Project`` in this process, so the server has to run inside the
process that holds the storage root."""

from __future__ import annotations

from typing import TypedDict

from mcp.server import MCPServer
from mcp.server.mcpserver.exceptions import ToolError
from mcp.types import ToolAnnotations
from tz_ps_models import NetworkRecord, ProjectRecord, VersionId

from tz_ps_conductor import (
    NetworkNotFoundError,
    Project,
    ProjectFactory,
    ProjectNotFoundError,
    VersionNotFoundError,
)

SERVER_NAME = "TZ Power System Conductor"
_INSTRUCTIONS = (
    "Read the projects and networks a modeller keeps in Conductor on this machine. "
    "Start with list_projects, then list_networks, then get_network for one network."
)
_READ_ONLY = ToolAnnotations(read_only_hint=True, open_world_hint=False)


class ListedNetwork(TypedDict):
    name: str
    framework: str
    version_id: str
    created_at: str
    description: str
    timestep_count: int
    component_counts: dict[str, int]


class NetworkFacts(ListedNetwork):
    project: str


class ListedProject(TypedDict):
    name: str
    description: str
    networks: list[ListedNetwork]


class NetworkListing(TypedDict):
    projects: list[ListedProject]


class ProjectSummary(TypedDict):
    name: str
    description: str
    created_at: str
    network_count: int


class ProjectList(TypedDict):
    projects: list[ProjectSummary]


def build_mcp_server() -> MCPServer:
    server = MCPServer(SERVER_NAME, instructions=_INSTRUCTIONS)

    @server.tool(annotations=_READ_ONLY)
    def list_networks(project: str | None = None, network: str | None = None) -> NetworkListing:
        """List the projects and the networks in each, with no values.

        ``project`` and ``network`` each keep only the names that hold the text, in any
        case. A project with no network that matches ``network`` is left out.
        """
        return {"projects": _list_projects(project, network)}

    @server.tool(annotations=_READ_ONLY)
    def list_projects() -> ProjectList:
        """List the projects, with how many networks each holds and none of those networks.

        list_networks lists the networks.
        """
        factory = Project.build_default_factory()
        return {"projects": [_build_project_summary(record) for record in _list_records(factory)]}

    @server.tool(annotations=_READ_ONLY)
    def get_network(project: str, network: str, version_id: str | None = None) -> NetworkFacts:
        """Read one network's facts, with no values: the same facts as its list_networks
        entry, plus its project.

        ``project`` and ``network`` are exact names. ``version_id`` omitted reads the
        current version.
        """
        try:
            record = (
                Project.build_default_factory()
                .get(project)
                .get_network_record(
                    network, version_id=None if version_id is None else VersionId(version_id)
                )
            )
        except (ProjectNotFoundError, NetworkNotFoundError, VersionNotFoundError) as exc:
            raise ToolError(str(exc)) from exc
        return {"project": record.key.project, **_build_listed_network(record)}

    return server


def _list_records(factory: ProjectFactory) -> list[ProjectRecord]:
    return sorted(factory.list_project_records(), key=lambda record: record.project.name)


def _build_project_summary(record: ProjectRecord) -> ProjectSummary:
    return {
        "name": record.project.name,
        "description": record.project.description,
        "created_at": record.created_at.isoformat(),
        "network_count": record.network_count,
    }


def _list_projects(project_text: str | None, network_text: str | None) -> list[ListedProject]:
    factory = Project.build_default_factory()
    listed: list[ListedProject] = []
    for record in _list_records(factory):
        name = record.project.name
        if not _is_match(name, project_text):
            continue
        networks = [
            _build_listed_network(network_record)
            for network_record in sorted(
                factory.get(name).list_network_records(),
                key=lambda network_record: network_record.key.name,
            )
            if _is_match(network_record.key.name, network_text)
        ]
        if network_text is not None and not networks:
            continue
        listed.append(
            {"name": name, "description": record.project.description, "networks": networks}
        )
    return listed


def _build_listed_network(record: NetworkRecord) -> ListedNetwork:
    return {
        "name": record.key.name,
        "framework": record.framework_name,
        "version_id": str(record.version.version_id),
        "created_at": record.created_at.isoformat(),
        "description": record.description,
        "timestep_count": len(record.timesteps),
        "component_counts": dict(record.component_counts),
    }


def _is_match(name: str, text: str | None) -> bool:
    return text is None or text.casefold() in name.casefold()
