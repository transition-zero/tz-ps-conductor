from __future__ import annotations

from collections.abc import Sequence
from typing import Any

from sqlalchemy import ARRAY, BigInteger, ColumnElement, Row, Select, any_, func, literal, select
from sqlalchemy.ext.asyncio import AsyncConnection
from tz_ps_models import (
    NetworkKey,
    NetworkOrder,
    NetworkStatus,
    NetworkSummary,
    NetworkSummaryPage,
    VersionId,
)

from tz_ps_datawarehouse.adapters.outbound.postgresql._labels import (
    COMPONENT_COUNTS,
    NETWORK_CREATED_AT,
    PROJECT_NAME,
)
from tz_ps_datawarehouse.adapters.outbound.postgresql._records import (
    BYTE_ORDER,
    build_component_counts_query,
    build_project_sort_name,
)
from tz_ps_datawarehouse.adapters.outbound.postgresql._schema import NETWORK, PROJECT, VERSION

PROJECT_SORT_NAME = "project_sort_name"
SNAPSHOT_COUNT = "snapshot_count"


def build_summary_page_query(
    order: NetworkOrder,
    *,
    project: str | None,
    search: str,
    limit: int,
    offset: int,
    network_ids: Sequence[int] | None = None,
) -> Select[Any]:
    """The page is picked from ``network`` and ``project`` alone, so only its rows join
    their current version and count their components."""
    page_query = _build_page_query(
        order, project=project, search=search, limit=limit, offset=offset
    )
    if network_ids is not None:
        page_query = page_query.where(
            NETWORK.c.network_id == any_(literal(list(network_ids), type_=ARRAY(BigInteger)))
        )
    page = page_query.subquery("page")
    return (
        select(
            page.c[PROJECT_NAME],
            page.c.name,
            page.c[NETWORK_CREATED_AT],
            VERSION.c.framework_name,
            VERSION.c.version_number,
            VERSION.c.created_at,
            VERSION.c.status,
            func.cardinality(VERSION.c.timesteps).label(SNAPSHOT_COUNT),
            build_component_counts_query().label(COMPONENT_COUNTS),
        )
        .select_from(page)
        .join(
            VERSION,
            (VERSION.c.network_id == page.c.network_id)
            & (VERSION.c.version_number == page.c.current_version_number),
        )
        .order_by(
            *_build_sort_keys(
                order, page.c[PROJECT_SORT_NAME], page.c.name, page.c.current_created_at
            )
        )
    )


def _build_page_query(
    order: NetworkOrder, *, project: str | None, search: str, limit: int, offset: int
) -> Select[Any]:
    every_network = select(
        NETWORK.c.network_id,
        NETWORK.c.current_version_number,
        NETWORK.c.current_created_at,
        PROJECT.c.name.label(PROJECT_NAME),
        build_project_sort_name().label(PROJECT_SORT_NAME),
        NETWORK.c.name,
        NETWORK.c.created_at.label(NETWORK_CREATED_AT),
    ).join(PROJECT, PROJECT.c.project_id == NETWORK.c.project_id)
    return (
        _build_narrowed_query(every_network, project, search)
        .order_by(
            *_build_sort_keys(
                order, build_project_sort_name(), NETWORK.c.name, NETWORK.c.current_created_at
            )
        )
        .limit(limit)
        .offset(offset)
    )


def _build_sort_keys(
    order: NetworkOrder,
    project_sort_name: ColumnElement[str],
    network_name: ColumnElement[str],
    current_created_at: ColumnElement[Any],
) -> tuple[ColumnElement[Any], ...]:
    project = project_sort_name.collate(BYTE_ORDER)
    project_in_any_case = func.lower(project_sort_name).collate(BYTE_ORDER)
    name_in_any_case = func.lower(network_name).collate(BYTE_ORDER)
    first: ColumnElement[Any] = {
        NetworkOrder.NAME: name_in_any_case,
        NetworkOrder.NAME_DESCENDING: name_in_any_case.desc(),
        NetworkOrder.PROJECT: project_in_any_case,
        NetworkOrder.PROJECT_DESCENDING: project_in_any_case.desc(),
        NetworkOrder.LAST_UPDATED_LAST: current_created_at,
        NetworkOrder.LAST_UPDATED_FIRST: current_created_at.desc(),
    }[order]
    return (first, project_in_any_case, project, network_name.collate(BYTE_ORDER))


async def read_casefolded_summary_page(
    connection: AsyncConnection,
    order: NetworkOrder,
    project: str | None,
    search: str,
    limit: int,
    offset: int,
) -> NetworkSummaryPage:
    """Fold ordered names locally for PostgreSQL versions before 18."""
    needle = search.casefold()
    names = _build_narrowed_query(
        select(NETWORK.c.network_id, NETWORK.c.name).join(
            PROJECT, PROJECT.c.project_id == NETWORK.c.project_id
        ),
        project,
        search="",
    ).order_by(
        *_build_sort_keys(
            order, build_project_sort_name(), NETWORK.c.name, NETWORK.c.current_created_at
        )
    )
    selected: list[int] = []
    total = 0
    async with connection.stream(names) as rows:
        async for network_id, name in rows:
            if needle in name.casefold():
                if offset <= total < offset + limit:
                    selected.append(network_id)
                total += 1
    page = build_summary_page_query(
        order, project=None, search="", limit=limit, offset=0, network_ids=selected
    )
    found = await connection.execute(page)
    return NetworkSummaryPage(items=tuple(map(build_network_summary, found)), total=total)


def build_summary_total_query(project: str | None, search: str) -> Select[Any]:
    return _build_narrowed_query(
        select(func.count())
        .select_from(NETWORK)
        .join(PROJECT, PROJECT.c.project_id == NETWORK.c.project_id),
        project,
        search,
    )


def _build_narrowed_query(query: Select[Any], project: str | None, search: str) -> Select[Any]:
    if project is not None:
        query = query.where(PROJECT.c.name == project)
    if not search:
        return query
    collation = "pg_unicode_fast"
    name = func.casefold(NETWORK.c.name.collate(collation))
    needle = func.casefold(literal(search).collate(collation))
    return query.where(func.strpos(name, needle) > 0)


def build_network_summary(row: Row[Any]) -> NetworkSummary:
    """``row`` is a row of ``build_summary_page_query``."""
    return NetworkSummary(
        key=NetworkKey(row._mapping[PROJECT_NAME], row.name),
        framework_name=row.framework_name,
        created_at=row._mapping[NETWORK_CREATED_AT],
        updated_at=row.created_at,
        version_id=VersionId(str(row.version_number)),
        status=NetworkStatus(row.status),
        component_counts=row._mapping[COMPONENT_COUNTS] or {},
        snapshot_count=row._mapping[SNAPSHOT_COUNT],
    )
