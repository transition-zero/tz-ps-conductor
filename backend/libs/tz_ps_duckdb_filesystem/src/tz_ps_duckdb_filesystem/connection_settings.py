"""The settings every DuckDB connection over a filesystem here must carry.

The caller owns its connection, so this answers the pairs rather than applying them, and
this package still declares no duckdb.
"""

from __future__ import annotations

import os
from pathlib import Path

BYTES_PER_THREAD = 134_217_728
"""128 MiB, near DuckDB's own guidance of 125 MB for each thread of a large query."""

_LEAST_THREADS = 1

_UNORDERED_ROWS = ("preserve_insertion_order", "false")
"""Left at DuckDB's default, true, the parquet writer holds each finished row group until
its turn in the query's row order, and that buffer neither spills nor shrinks as DuckDB
adds threads. No reader of these objects takes a row's position: each one joins on the
series identity and puts every value at the place its timestep index names.
"""


def build_connection_settings(
    memory_limit_bytes: int, temp_directory: Path
) -> tuple[tuple[str, str], ...]:
    """Both memory settings together: with a limit and nowhere to spill, a query that
    passes the limit fails instead of writing to disk."""
    return (
        ("memory_limit", f"{memory_limit_bytes}B"),
        ("temp_directory", temp_directory.as_posix()),
        _UNORDERED_ROWS,
        ("threads", str(calculate_thread_count(memory_limit_bytes))),
    )


def calculate_thread_count(memory_limit_bytes: int) -> int:
    """How many threads the memory limit affords, never more than the machine's own count.

    DuckDB takes the machine's count, which leaves each thread of a wide machine too
    little of a fixed limit to finish a large write.
    """
    cores = os.process_cpu_count() or _LEAST_THREADS
    return max(_LEAST_THREADS, min(cores, memory_limit_bytes // BYTES_PER_THREAD))
