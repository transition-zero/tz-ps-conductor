"""The bridge from the ObjectStore port to DuckDB, through fsspec."""

from __future__ import annotations

from tz_ps_duckdb_filesystem.object_store_filesystem import PROTOCOL, ObjectStoreFileSystem

__all__ = ["PROTOCOL", "ObjectStoreFileSystem"]
