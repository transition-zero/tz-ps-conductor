from collections.abc import Callable, Iterable
from typing import Any

from tz_ps_models import NetworkOrder, NetworkRecord, NetworkSummary, NetworkSummaryPage
from tz_ps_models.project import serialize_project_name


def build_network_summary(record: NetworkRecord) -> NetworkSummary:
    return NetworkSummary(
        key=record.key,
        framework_name=record.framework_name,
        created_at=record.created_at,
        updated_at=record.version.created_at,
        version_id=record.version.version_id,
        status=record.version.status,
        component_counts=record.component_counts,
        snapshot_count=len(record.timesteps),
    )


def normalise_name_case(name: str) -> str:
    """PostgreSQL's ``lower()`` is its counterpart there."""
    return "".join(character.lower() for character in name)


_SORT_KEYS: dict[NetworkOrder, tuple[Callable[[NetworkSummary], Any], bool]] = {
    NetworkOrder.NAME: (lambda summary: normalise_name_case(summary.key.name), False),
    NetworkOrder.NAME_DESCENDING: (lambda summary: normalise_name_case(summary.key.name), True),
    NetworkOrder.PROJECT: (lambda summary: _build_project_sort(summary), False),
    NetworkOrder.PROJECT_DESCENDING: (lambda summary: _build_project_sort(summary), True),
    NetworkOrder.LAST_UPDATED_LAST: (lambda summary: summary.updated_at, False),
    NetworkOrder.LAST_UPDATED_FIRST: (lambda summary: summary.updated_at, True),
}


def list_summaries_in_order(
    summaries: Iterable[NetworkSummary], order: NetworkOrder
) -> list[NetworkSummary]:
    """Projects compare in any case, then by code point, and names by code point, with the
    reserved project as its token, as every backend orders them. A reversed sort keeps its
    ties in the order of the first sort."""
    by_project_then_name = sorted(summaries, key=_build_name_sort_key)
    key, descending = _SORT_KEYS[order]
    return sorted(by_project_then_name, key=key, reverse=descending)


def build_summary_page(
    summaries: Iterable[NetworkSummary],
    order: NetworkOrder,
    *,
    search: str,
    limit: int,
    offset: int,
) -> NetworkSummaryPage:
    needle = normalise_name_case(search)
    found = (summary for summary in summaries if needle in normalise_name_case(summary.key.name))
    ordered = list_summaries_in_order(found, order)
    return NetworkSummaryPage(items=tuple(ordered[offset : offset + limit]), total=len(ordered))


def _build_project_sort(summary: NetworkSummary) -> str:
    return normalise_name_case(serialize_project_name(summary.key.project))


def _build_name_sort_key(summary: NetworkSummary) -> tuple[str, str, str]:
    project = serialize_project_name(summary.key.project)
    return (normalise_name_case(project), project, summary.key.name)
