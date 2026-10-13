"""The search across every network and version, in SQL."""

from __future__ import annotations

from sqlalchemy.ext.asyncio import AsyncEngine
from tz_ps_models import NetworkKey, VersionMatch, VersionQuery

from tz_ps_datawarehouse.adapters.outbound.postgresql._records import build_version_info
from tz_ps_datawarehouse.adapters.outbound.postgresql._search import build_version_search_query
from tz_ps_datawarehouse.warehouse import AsyncNetworkSearch


class PostgresqlNetworkSearch(AsyncNetworkSearch):
    def __init__(self, engine: AsyncEngine) -> None:
        self._engine = engine

    async def list_matching_versions(self, query: VersionQuery) -> list[VersionMatch]:
        async with self._engine.connect() as connection:
            rows = (await connection.execute(build_version_search_query(query))).all()
        return [
            VersionMatch(key=NetworkKey(row.project, row.network), version=build_version_info(row))
            for row in rows
        ]
