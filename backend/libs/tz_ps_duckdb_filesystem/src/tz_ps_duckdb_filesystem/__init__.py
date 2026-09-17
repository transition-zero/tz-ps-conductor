"""The bridge from the ObjectStore port to DuckDB, through fsspec."""

from __future__ import annotations

from tz_ps_duckdb_filesystem.handover_filesystem import (
    SERIES,
    TOPOLOGY,
    HandoverFileSystem,
)
from tz_ps_duckdb_filesystem.object_store_filesystem import PROTOCOL, ObjectStoreFileSystem

__all__ = [
    "PROTOCOL",
    "ObjectStoreFileSystem",
    "HandoverFileSystem",
    "TOPOLOGY",
    "SERIES",
]
