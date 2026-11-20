"""The tools call ``Project`` in this process, so the server has to run inside the
process that holds the storage root."""

from __future__ import annotations

from typing import TypedDict

from mcp.server import MCPServer
from mcp.types import ToolAnnotations
from tz_ps_models import NetworkRecord

from tz_ps_conductor import Project

SERVER_NAME = "TZ Power System Conductor"
_INSTRUCTIONS = (
    "Read the projects and networks a modeller keeps in Conductor on this machine. "
    "Start with list_projects, then list_networks."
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
        projects = [
            _build_project_summary(project)
            for project in sorted(Project.list_projects(), key=lambda project: project.name)
        ]
        return {"projects": projects}

    return server


def _build_project_summary(project: Project) -> ProjectSummary:
    return {
        "name": project.name,
        "description": project.description,
        "created_at": project.created_at.isoformat(),
        "network_count": project.record.network_count,
    }


def _list_projects(project_text: str | None, network_text: str | None) -> list[ListedProject]:
    listed: list[ListedProject] = []
    for project in sorted(Project.list_projects(), key=lambda project: project.name):
        if not _is_match(project.name, project_text):
            continue
        networks = [
            _build_listed_network(record)
            for record in sorted(project.list_network_records(), key=lambda record: record.key.name)
            if _is_match(record.key.name, network_text)
        ]
        if network_text is not None and not networks:
            continue
        listed.append(
            {"name": project.name, "description": project.description, "networks": networks}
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
