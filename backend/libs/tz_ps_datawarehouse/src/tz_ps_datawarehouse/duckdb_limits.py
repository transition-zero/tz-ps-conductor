"""How much memory DuckDB may use, where it puts what does not fit, and how many threads
each connection runs.

Left alone, DuckDB's ``memory_limit`` is about 80% of the machine's memory, so a large
query grows until the operating system kills the process. Both settings are needed
together: with a limit and nowhere to spill, a query that exceeds the limit fails.
Left alone, ``threads`` is one per core for every connection, so requests at once
contend for the same cores.
"""

from __future__ import annotations

from dataclasses import dataclass
from pathlib import Path

DEFAULT_DUCKDB_MEMORY_LIMIT_BYTES = 1_073_741_824
"""1 GiB. Measured: 110 million rows peak at 1.69 GB of process memory under this cap."""

DEFAULT_DUCKDB_THREADS = 2
"""Measured at four requests at once: 3.3 times faster than one per core, and 6 times less
memory, at a cost of 30 per cent on one simple query alone."""

DUCKDB_TEMP_DIRECTORY = "duckdb-temp"


@dataclass(frozen=True)
class DuckdbLimits:
    memory_limit_bytes: int
    temp_directory: Path
    threads: int | None = None
    """None leaves DuckDB's own, one per core."""

    @classmethod
    def build_default(cls, root: Path) -> DuckdbLimits:
        return cls(
            DEFAULT_DUCKDB_MEMORY_LIMIT_BYTES, root / DUCKDB_TEMP_DIRECTORY, DEFAULT_DUCKDB_THREADS
        )

    @property
    def settings(self) -> tuple[tuple[str, str], ...]:
        threads = () if self.threads is None else (("threads", str(self.threads)),)
        return (
            ("memory_limit", f"{self.memory_limit_bytes}B"),
            ("temp_directory", self.temp_directory.as_posix()),
            *threads,
        )
