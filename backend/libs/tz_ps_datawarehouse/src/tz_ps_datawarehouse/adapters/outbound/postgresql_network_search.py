"""Searches across every network and version, in SQL."""

from __future__ import annotations

from sqlalchemy.ext.asyncio import AsyncEngine
from tz_ps_models import Edge, EdgeQuery, NetworkKey, VersionMatch, VersionQuery

from tz_ps_datawarehouse.adapters.outbound._postgresql_networks import (
    get_version_at,
    lock_network_for_read,
)
from tz_ps_datawarehouse.adapters.outbound._postgresql_records import build_version_info
from tz_ps_datawarehouse.adapters.outbound._postgresql_search import (
    build_edges_query,
    build_version_search_query,
)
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

    async def list_edges(self, query: EdgeQuery) -> list[Edge]:
        async with self._engine.begin() as connection:
            network = await lock_network_for_read(connection, query.key)
            found = await get_version_at(connection, query.key, network, query.version_id)
            statement = build_edges_query(
                network.network_id, list(found.row.ancestors), query.bus_names
            )
            rows = (await connection.execute(statement)).all()
        return [
            Edge(component_type=row.component_type, name=row.name, bus0=row.bus0, bus1=row.bus1)
            for row in rows
        ]
