from __future__ import annotations

from typing import Any, TypedDict

from mcp.server import MCPServer
from mcp.server.mcpserver import Context
from tz_ps_models import VersionId, VersionInfo

from tz_ps_conductor import Project
from tz_ps_conductor.series_patch import SeriesItem
from tz_ps_conductor.version_comparison import (
    ComponentTypeComparison,
    FieldChange,
    SeriesComparison,
    VersionComparison,
)
from tz_ps_http.mcp.tool_support import (
    READ_ONLY,
    REMOVES,
    SavedVersion,
    build_saved_version,
    build_version_note,
    raise_refusals_as_tool_errors,
    validate_current_version,
)


class CopiedVersion(TypedDict):
    project: str
    network: str
    version_id: str


class ListedVersion(TypedDict):
    version_id: str
    version_number: int
    title: str
    description: str
    created_at: str
    status: str
    parent_version_id: str | None
    restored_from: str | None
    authoring_run_id: str | None
    copied_from: CopiedVersion | None


class VersionList(TypedDict):
    project: str
    name: str
    versions: list[ListedVersion]


class ChangedField(TypedDict):
    field: str
    from_value: Any
    to_value: Any


class ChangedComponent(TypedDict):
    name: str
    fields: list[ChangedField]


class ComponentDifference(TypedDict):
    added: list[str]
    removed: list[str]
    changed: list[ChangedComponent]


class SeriesName(TypedDict):
    type: str
    attribute: str
    component: str


class SeriesDifference(TypedDict):
    added: list[SeriesName]
    removed: list[SeriesName]
    changed_length: list[SeriesName]


class NamedDifference(TypedDict):
    added: list[str]
    removed: list[str]
    changed: list[str]


class VersionDifference(TypedDict):
    from_version: ListedVersion
    to_version: ListedVersion
    description_changed: bool
    timesteps_changed: bool
    from_timestep_count: int
    to_timestep_count: int
    components: dict[str, ComponentDifference]
    series: SeriesDifference
    constraints: NamedDifference


def add_version_tools(server: MCPServer) -> None:
    @server.tool(annotations=READ_ONLY)
    def list_versions(project: str, network: str, solved: bool | None = None) -> VersionList:
        """List a network's versions, oldest first. ``solved`` keeps only the versions a
        solve wrote, or only those it did not. ``copied_from`` names the project, network
        and version a copied network's first version came from."""
        with raise_refusals_as_tool_errors():
            owner = Project.get(project)
            history = owner.list_versions(network, solved=solved)
        return {
            "project": owner.name,
            "name": network,
            "versions": [_build_listed_version(info) for info in history],
        }

    @server.tool(annotations=READ_ONLY)
    def compare_versions(
        project: str, network: str, from_version_id: str, to_version_id: str
    ) -> VersionDifference:
        """Say what differs between two versions of a network, whichever derives from
        which: components added, removed and changed field by field, by type; series added,
        removed or of another length; constraints by name; the time axis and the
        description. No series' values are compared, so a series whose values alone
        changed is not listed.
        """
        with raise_refusals_as_tool_errors():
            comparison = Project.get(project).compare_versions(
                network, VersionId(from_version_id), VersionId(to_version_id)
            )
        return _build_version_difference(comparison)

    @server.tool(annotations=REMOVES)
    def restore_version(
        ctx: Context,
        project: str,
        network: str,
        expected_version_id: str,
        version_id: str,
        title: str | None = None,
    ) -> SavedVersion:
        """Save an earlier version's content as a new version on top of the current one,
        with no results. Every version in between is kept. Restoring the current version
        writes nothing.
        """
        with raise_refusals_as_tool_errors():
            owner = Project.get(project)
            before = validate_current_version(owner, network, expected_version_id)
            saved = owner.restore_version(
                network,
                VersionId(version_id),
                title=title,
                description=build_version_note(ctx),
                expected_version_id=before,
            )
        return build_saved_version(owner.name, network, saved.version_id, before)


def _build_listed_version(info: VersionInfo) -> ListedVersion:
    return {
        "version_id": str(info.version_id),
        "version_number": info.version_number,
        "title": info.title,
        "description": info.description,
        "created_at": info.created_at.isoformat(),
        "status": info.status.value,
        "parent_version_id": _as_text(info.parent_version_id),
        "restored_from": _as_text(info.restored_from),
        "authoring_run_id": info.authoring_run_id,
        "copied_from": None
        if info.copied_from is None
        else {
            "project": info.copied_from.project,
            "network": info.copied_from.network,
            "version_id": str(info.copied_from.version_id),
        },
    }


def _as_text(version_id: VersionId | None) -> str | None:
    return None if version_id is None else str(version_id)


def _build_version_difference(comparison: VersionComparison) -> VersionDifference:
    before, after = comparison.from_record, comparison.to_record
    constraints = comparison.constraints
    return {
        "from_version": _build_listed_version(before.version),
        "to_version": _build_listed_version(after.version),
        "description_changed": comparison.has_changed_description,
        "timesteps_changed": comparison.has_changed_timesteps,
        "from_timestep_count": len(before.timesteps),
        "to_timestep_count": len(after.timesteps),
        "components": {
            token: _build_component_difference(compared)
            for token, compared in comparison.components.items()
        },
        "series": _build_series_difference(comparison.series),
        "constraints": {
            "added": [constraint.name for constraint in constraints.added],
            "removed": [constraint.name for constraint in constraints.removed],
            "changed": [changed.name for changed in constraints.changed],
        },
    }


def _build_component_difference(compared: ComponentTypeComparison) -> ComponentDifference:
    return {
        "added": [component.name for component in compared.added],
        "removed": [component.name for component in compared.removed],
        "changed": [
            {
                "name": component.name,
                "fields": [_build_changed_field(change) for change in component.fields],
            }
            for component in compared.changed
        ],
    }


def _build_changed_field(change: FieldChange) -> ChangedField:
    return {"field": change.field, "from_value": change.from_value, "to_value": change.to_value}


def _build_series_difference(compared: SeriesComparison) -> SeriesDifference:
    return {
        "added": [_build_series_name(series.item) for series in compared.added],
        "removed": [_build_series_name(series.item) for series in compared.removed],
        "changed_length": [_build_series_name(series.item) for series in compared.changed],
    }


def _build_series_name(item: SeriesItem) -> SeriesName:
    return {"type": item.url_token, "attribute": item.attribute, "component": item.component_name}
