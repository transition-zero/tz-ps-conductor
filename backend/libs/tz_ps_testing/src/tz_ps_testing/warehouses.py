"""What a test gives a warehouse factory: its storage config, and an object store held in
memory."""

from __future__ import annotations

from tz_ps_datawarehouse import LogCap, StorageConfig, WarehouseDependencies
from tz_ps_ports import ObjectStore
from tz_ps_testing.in_memory_object_store import InMemoryObjectStore


def build_warehouse_dependencies(
    storage: StorageConfig,
    *,
    object_store: ObjectStore | None = None,
    log_cap: LogCap | None = None,
) -> WarehouseDependencies:
    """A fresh in-memory object store unless one is given.

    A test that opens one root twice and reads a stored workflow's code through the second
    warehouse must pass one store to both: a PostgreSQL warehouse keeps that code there,
    where a file-backed one keeps it in the project directory.
    """
    return WarehouseDependencies(
        storage=storage,
        object_store=InMemoryObjectStore() if object_store is None else object_store,
        log_cap=LogCap() if log_cap is None else log_cap,
    )
