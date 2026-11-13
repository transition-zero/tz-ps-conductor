from collections.abc import Callable, Iterable
from datetime import UTC, datetime, timedelta
from typing import Any

from tz_ps_models import NetworkOrder, NetworkRecord, NetworkSummary, NetworkSummaryPage
from tz_ps_models.project import serialize_project_name

EPOCH = datetime(1970, 1, 1, tzinfo=UTC)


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


def build_summary_sort_key(order: NetworkOrder) -> Callable[[NetworkSummary], tuple[Any, ...]]:
    """Names compare by code point, with the reserved project as its token, as every
    backend orders them."""
    if order is NetworkOrder.LAST_UPDATED_FIRST:
        return lambda summary: (
            -_calculate_microseconds_since_epoch(summary.updated_at),
            *_build_name_sort_key(summary),
        )
    return _build_name_sort_key


def build_summary_page(
    summaries: Iterable[NetworkSummary], order: NetworkOrder, *, limit: int, offset: int
) -> NetworkSummaryPage:
    ordered = sorted(summaries, key=build_summary_sort_key(order))
    return NetworkSummaryPage(items=tuple(ordered[offset : offset + limit]), total=len(ordered))


def _build_name_sort_key(summary: NetworkSummary) -> tuple[str, str]:
    return (serialize_project_name(summary.key.project), summary.key.name)


def _calculate_microseconds_since_epoch(moment: datetime) -> int:
    """An exact integer, so negating it reverses the order with no rounding."""
    return (moment - EPOCH) // timedelta(microseconds=1)
