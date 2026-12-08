from __future__ import annotations

from typing import Annotated, Any, NotRequired, TypedDict

from mcp.server import MCPServer
from mcp.server.mcpserver import Context
from mcp.types import CallToolResult
from pydantic import Field
from tz_ps_models import UnknownComponentTypeError, VersionId, VersionInfo

from tz_ps_conductor import Project
from tz_ps_conductor.component_type_spellings import ComponentTypeSpellings
from tz_ps_conductor.version_comparison import FieldChange, VersionComparison
from tz_ps_http.mcp.errors import UnknownChangeGroupError
from tz_ps_http.mcp.result_tools import CUSTOM_CONSTRAINTS
from tz_ps_http.mcp.tool_support import (
    READ_ONLY,
    REMOVES,
    ResponseCap,
    SavedVersion,
    build_saved_version,
    build_version_note,
    get_declared_type,
    raise_refusals_as_tool_errors,
    validate_current_version,
)
from tz_ps_http.schemas import MAX_PAGE_LIMIT

SERIES = "series"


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


class VersionPage(TypedDict):
    project: str
    name: str
    total: int
    offset: int
    next_offset: int | None
    versions: list[ListedVersion]


class ChangedField(TypedDict):
    field: str
    from_value: Any
    to_value: Any


class VersionChange(TypedDict):
    """A component or a constraint answers ``name``, and a changed component its
    ``fields``; a series answers ``type``, ``attribute`` and ``component``."""

    group: str
    change: str
    name: NotRequired[str]
    fields: NotRequired[list[ChangedField]]
    type: NotRequired[str]
    attribute: NotRequired[str]
    component: NotRequired[str]


class VersionDifference(TypedDict):
    from_version: ListedVersion
    to_version: ListedVersion
    description_changed: bool
    timesteps_changed: bool
    from_timestep_count: int
    to_timestep_count: int
    counts: dict[str, dict[str, int]]
    total: int
    offset: int
    next_offset: int | None
    changes: list[VersionChange]


def add_version_tools(server: MCPServer, cap: ResponseCap) -> None:
    @server.tool(annotations=READ_ONLY)
    def list_versions(
        project: str,
        network: str,
        solved: bool | None = None,
        limit: Annotated[int, Field(ge=1, le=MAX_PAGE_LIMIT)] = 50,
        offset: Annotated[int, Field(ge=0)] = 0,
    ) -> Annotated[CallToolResult, VersionPage]:
        """Read one page of a network's versions, newest first. ``solved`` keeps only the
        versions a solve wrote, or only those it did not. ``copied_from`` names the
        project, network and version a copied network's first version came from.
        ``total`` counts every version it keeps; pass ``next_offset`` back as ``offset``
        while it is not null."""
        with raise_refusals_as_tool_errors():
            owner = Project.get(project)
            history = owner.list_versions(network, solved=solved)
            versions = [_build_listed_version(info) for info in reversed(history)]
            return cap.build_page_within_cap(
                {"project": owner.name, "name": network}, "versions", versions, offset, limit
            )

    @server.tool(annotations=READ_ONLY)
    def compare_versions(
        project: str,
        network: str,
        from_version_id: str,
        to_version_id: str,
        group: str | None = None,
        limit: Annotated[int, Field(ge=1, le=MAX_PAGE_LIMIT)] = 50,
        offset: Annotated[int, Field(ge=0)] = 0,
    ) -> Annotated[CallToolResult, VersionDifference]:
        """Say what differs between two versions of a network, whichever derives from
        which: whether the time axis and the description changed, and one page of
        ``changes``. A component added, removed or changed field by field is in the group
        of its type; a series added, removed or of another length is in the group
        ``series``; a constraint, by name, is in ``custom_constraints``. No series' values
        are compared, so a series whose values alone changed is not listed.

        ``counts`` holds every group that differs, with how many of its members each
        change holds, whatever the page. ``group`` keeps the changes of one group.
        ``total`` counts the changes it keeps; pass ``next_offset`` back as ``offset``
        while it is not null.
        """
        with raise_refusals_as_tool_errors():
            comparison = Project.get(project).compare_versions(
                network, VersionId(from_version_id), VersionId(to_version_id)
            )
            changes = _list_changes(comparison)
            facts = _build_difference_facts(comparison, changes)
            if group is not None:
                kept = _get_group_name(comparison, group)
                changes = [change for change in changes if change["group"] == kept]
            return cap.build_page_within_cap(facts, "changes", changes, offset, limit)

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


def _build_difference_facts(
    comparison: VersionComparison, changes: list[VersionChange]
) -> dict[str, Any]:
    before, after = comparison.from_record, comparison.to_record
    counts: dict[str, dict[str, int]] = {}
    for change in changes:
        by_change = counts.setdefault(change["group"], {})
        by_change[change["change"]] = by_change.get(change["change"], 0) + 1
    return {
        "from_version": _build_listed_version(before.version),
        "to_version": _build_listed_version(after.version),
        "description_changed": comparison.has_changed_description,
        "timesteps_changed": comparison.has_changed_timesteps,
        "from_timestep_count": len(before.timesteps),
        "to_timestep_count": len(after.timesteps),
        "counts": counts,
    }


def _list_changes(comparison: VersionComparison) -> list[VersionChange]:
    """In one fixed order, so an ``offset`` names the same change on every call."""
    changes: list[VersionChange] = []
    for token, compared in comparison.components.items():
        changes += [
            {"group": token, "change": change, "name": component.name}
            for change, held in (("added", compared.added), ("removed", compared.removed))
            for component in held
        ]
        changes += [
            {
                "group": token,
                "change": "changed",
                "name": component.name,
                "fields": [_build_changed_field(field) for field in component.fields],
            }
            for component in compared.changed
        ]
    series, constraints = comparison.series, comparison.constraints
    changes += [
        {
            "group": SERIES,
            "change": change,
            "type": compared_series.item.url_token,
            "attribute": compared_series.item.attribute,
            "component": compared_series.item.component_name,
        }
        for change, held in (
            ("added", series.added),
            ("removed", series.removed),
            ("changed_length", series.changed),
        )
        for compared_series in held
    ]
    changes += [
        {"group": CUSTOM_CONSTRAINTS, "change": change, "name": constraint.name}
        for change, held in (
            ("added", constraints.added),
            ("removed", constraints.removed),
            ("changed", constraints.changed),
        )
        for constraint in held
    ]
    return changes


def _get_group_name(comparison: VersionComparison, group: str) -> str:
    other_groups = (SERIES, CUSTOM_CONSTRAINTS)
    if group in other_groups:
        return group
    spellings = ComponentTypeSpellings.build_for_framework(comparison.to_record.framework_name)
    try:
        return get_declared_type(spellings, group).url_token
    except UnknownComponentTypeError as failure:
        raise UnknownChangeGroupError(group, other_groups) from failure


def _build_changed_field(change: FieldChange) -> ChangedField:
    return {"field": change.field, "from_value": change.from_value, "to_value": change.to_value}
