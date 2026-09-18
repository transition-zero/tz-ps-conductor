"""The bridge from a NetworkHandover to DuckDB, through fsspec."""

from __future__ import annotations

from tz_ps_duckdb_filesystem.handover_filesystem import (
    PROTOCOL,
    SERIES,
    TOPOLOGY,
    HandoverFileSystem,
)

__all__ = [
    "PROTOCOL",
    "HandoverFileSystem",
    "TOPOLOGY",
    "SERIES",
]
