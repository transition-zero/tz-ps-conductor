from __future__ import annotations

from collections.abc import Sequence
from typing import Annotated, Any, NotRequired, TypedDict

from mcp.server import MCPServer
from mcp.server.mcpserver import Context
from mcp.types import CallToolResult
from pydantic import Field
from tz_ps_models import CopiedFrom, UnknownComponentTypeError, VersionId, VersionInfo

from tz_ps_conductor import Project
from tz_ps_conductor.component_type_spellings import ComponentTypeSpellings
from tz_ps_conductor.series_read import SeriesValueDifference
from tz_ps_conductor.version_comparison import (
    FieldChange,
    VersionComparison,
    WeightingSummary,
)
from tz_ps_http.mcp.errors import UncomparedSeriesValuesError, UnknownChangeGroupError
from tz_ps_http.mcp.result_tools import CUSTOM_CONSTRAINTS
from tz_ps_http.mcp.tool_support import (
    READ_ONLY,
    REMOVES,
    ResponseCap,
    SavedVersion,
    build_saved_version,
    build_version_name,
    build_version_note,
    get_declared_type,
    is_version_number_shared,
    list_versions_if_held,
    raise_refusals_as_tool_errors,
    validate_current_version,
)
from tz_ps_http.schemas import MAX_PAGE_LIMIT

SERIES = "series"
DERIVED_VALUES = "derived_values"
SNAPSHOT_WEIGHTINGS = "snapshot_weightings"
_OTHER_GROUPS = (SERIES, CUSTOM_CONSTRAINTS, DERIVED_VALUES, SNAPSHOT_WEIGHTINGS)


class CopiedVersion(TypedDict):
    project: str
    network: str
    version_id: str
    version_number: int | None
    version_title: str | None
    version_number_is_shared: bool | None


class ListedVersion(TypedDict):
    version_id: str
    version_number: int
    version_number_is_shared: bool
    title: str
    description: str
    created_at: str
    status: str
    parent_version_id: str | None
    parent_version_number: int | None
    parent_version_title: str | None
    parent_version_number_is_shared: bool | None
    restored_from: str | None
    restored_from_version_number: int | None
    restored_from_version_title: str | None
    restored_from_version_number_is_shared: bool | None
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


class SeriesToCompare(TypedDict):
    type: str
    attribute: str
    components: NotRequired[list[str]]


class ValueDifference(TypedDict):
    changed_count: int
    first_changed_timestep: str
    last_changed_timestep: str
    max_absolute_difference: float | None
    mean_difference: float | None


class VersionChange(TypedDict):
    """A component, a constraint, a derived value or a weighting answers ``name``, and
    one that changed its ``fields``; a series answers ``type``, ``attribute`` and
    ``component``, and one whose values changed their ``difference``."""

    group: str
    change: str
    name: NotRequired[str]
    fields: NotRequired[list[ChangedField]]
    type: NotRequired[str]
    attribute: NotRequired[str]
    component: NotRequired[str]
    difference: NotRequired[ValueDifference]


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
        project, network and version a copied network's first version came from. A
        version's number and title are null when no read reaches that version.
        ``version_number_is_shared`` says another version holds the same number, as two
        versions saved on one parent do. ``total`` counts every version it keeps; pass
        ``next_offset`` back as ``offset`` while it is not null."""
        with raise_refusals_as_tool_errors():
            owner = Project.get(project)
            history = owner.list_versions(network)
            kept = history if solved is None else owner.list_versions(network, solved=solved)
            versions = [_build_listed_version(info, history) for info in reversed(kept)]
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
        series_values: SeriesToCompare | None = None,
    ) -> Annotated[CallToolResult, VersionDifference]:
        """Say what differs between two versions of a network, whichever derives from
        which: whether the time axis and the description changed, and one page of
        ``changes``. A component added, removed or changed field by field is in the group
        of its type; a series added, removed or of another length is in the group
        ``series``; a constraint, by name, is in ``custom_constraints``, and a derived
        value in ``derived_values``. A snapshot weighting with another value at a
        timestep both versions hold is in ``snapshot_weightings``, with the count of
        timesteps at each of its values, at most five, in each version.

        No series' values are compared unless ``series_values`` names one ``type`` and
        ``attribute``, and the ``components`` to keep if not all. Each of those series
        whose values differ is then in ``series`` as ``changed_values``, with its
        ``difference``: how many timesteps changed, the first and the last of them, and
        the largest and the mean of the second version's value less the first's. It
        answers no value: read_input_series does. Two versions with different timesteps
        are refused.

        ``counts`` holds every group that differs, with how many of its members each
        change holds, whatever the page. ``group`` keeps the changes of one group.
        ``total`` counts the changes it keeps; pass ``next_offset`` back as ``offset``
        while it is not null.
        """
        with raise_refusals_as_tool_errors():
            owner = Project.get(project)
            comparison = owner.compare_versions(
                network, VersionId(from_version_id), VersionId(to_version_id)
            )
            changes = _list_changes(
                comparison, _read_value_differences(owner, network, comparison, series_values)
            )
            facts = _build_difference_facts(comparison, changes, owner.list_versions(network))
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
        return build_saved_version(owner, network, saved.version_id, before)


def _build_listed_version(info: VersionInfo, history: Sequence[VersionInfo]) -> ListedVersion:
    parent = build_version_name(history, info.parent_version_id)
    restored = build_version_name(history, info.restored_from)
    return {
        "version_id": str(info.version_id),
        "version_number": info.version_number,
        "version_number_is_shared": is_version_number_shared(info, history),
        "title": info.title,
        "description": info.description,
        "created_at": info.created_at.isoformat(),
        "status": info.status.value,
        "parent_version_id": _as_text(info.parent_version_id),
        "parent_version_number": parent.number,
        "parent_version_title": parent.title,
        "parent_version_number_is_shared": parent.number_is_shared,
        "restored_from": _as_text(info.restored_from),
        "restored_from_version_number": restored.number,
        "restored_from_version_title": restored.title,
        "restored_from_version_number_is_shared": restored.number_is_shared,
        "authoring_run_id": info.authoring_run_id,
        "copied_from": None
        if info.copied_from is None
        else _build_copied_version(info.copied_from),
    }


def _build_copied_version(copied: CopiedFrom) -> CopiedVersion:
    version = build_version_name(
        list_versions_if_held(copied.project, copied.network), copied.version_id
    )
    return {
        "project": copied.project,
        "network": copied.network,
        "version_id": str(copied.version_id),
        "version_number": version.number,
        "version_title": version.title,
        "version_number_is_shared": version.number_is_shared,
    }


def _as_text(version_id: VersionId | None) -> str | None:
    return None if version_id is None else str(version_id)


def _build_difference_facts(
    comparison: VersionComparison, changes: list[VersionChange], history: Sequence[VersionInfo]
) -> dict[str, Any]:
    before, after = comparison.from_record, comparison.to_record
    counts: dict[str, dict[str, int]] = {}
    for change in changes:
        by_change = counts.setdefault(change["group"], {})
        by_change[change["change"]] = by_change.get(change["change"], 0) + 1
    return {
        "from_version": _build_listed_version(before.version, history),
        "to_version": _build_listed_version(after.version, history),
        "description_changed": comparison.has_changed_description,
        "timesteps_changed": comparison.has_changed_timesteps,
        "from_timestep_count": len(before.timesteps),
        "to_timestep_count": len(after.timesteps),
        "counts": counts,
    }


def _read_value_differences(
    owner: Project,
    network: str,
    comparison: VersionComparison,
    compared: SeriesToCompare | None,
) -> tuple[SeriesValueDifference, ...]:
    if compared is None:
        return ()
    if comparison.has_changed_timesteps:
        raise UncomparedSeriesValuesError
    spellings = ComponentTypeSpellings.build_for_framework(comparison.to_record.framework_name)
    return owner.read_series_value_differences(
        network,
        comparison.from_record.version.version_id,
        comparison.to_record.version.version_id,
        url_tokens=(get_declared_type(spellings, compared["type"]).url_token,),
        attributes=(compared["attribute"],),
        component_names=compared.get("components", ()),
    )


def _list_changes(
    comparison: VersionComparison, value_differences: tuple[SeriesValueDifference, ...]
) -> list[VersionChange]:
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
    labels = comparison.to_record.timesteps
    changes += [
        {
            "group": SERIES,
            "change": "changed_values",
            "type": difference.item.url_token,
            "attribute": difference.item.attribute,
            "component": difference.item.component_name,
            "difference": {
                "changed_count": difference.changed_count,
                "first_changed_timestep": labels[difference.first_changed_index],
                "last_changed_timestep": labels[difference.last_changed_index],
                "max_absolute_difference": difference.max_absolute_difference,
                "mean_difference": difference.mean_difference,
            },
        }
        for difference in value_differences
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
    derived = comparison.derived_values
    changes += [
        {"group": DERIVED_VALUES, "change": change, "name": derived_value.name}
        for change, held in (("added", derived.added), ("removed", derived.removed))
        for derived_value in held
    ]
    changes += [
        {
            "group": DERIVED_VALUES,
            "change": "changed",
            "name": derived_value.name,
            "fields": [_build_changed_field(field) for field in derived_value.fields],
        }
        for derived_value in derived.changed
    ]
    changes += [
        {
            "group": SNAPSHOT_WEIGHTINGS,
            "change": "changed",
            "name": weighting.name,
            "fields": [
                {
                    "field": "values",
                    "from_value": _build_weighting_counts(weighting.from_summary),
                    "to_value": _build_weighting_counts(weighting.to_summary),
                }
            ],
        }
        for weighting in comparison.snapshot_weightings.weightings
        if weighting.changed
    ]
    return changes


def _build_weighting_counts(summary: WeightingSummary) -> dict[str, Any]:
    return {
        "counts": [
            {"value": counted.value, "count": counted.snapshots} for counted in summary.values
        ],
        "other_count": summary.other_snapshots,
    }


def _get_group_name(comparison: VersionComparison, group: str) -> str:
    if group in _OTHER_GROUPS:
        return group
    spellings = ComponentTypeSpellings.build_for_framework(comparison.to_record.framework_name)
    try:
        return get_declared_type(spellings, group).url_token
    except UnknownComponentTypeError as failure:
        raise UnknownChangeGroupError(group, _OTHER_GROUPS) from failure


def _build_changed_field(change: FieldChange) -> ChangedField:
    return {"field": change.field, "from_value": change.from_value, "to_value": change.to_value}
