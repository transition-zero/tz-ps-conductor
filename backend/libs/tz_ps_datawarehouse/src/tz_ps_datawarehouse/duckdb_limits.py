"""How much memory DuckDB may use, and where it puts what does not fit.

Left alone, DuckDB's ``memory_limit`` is about 80% of the machine's memory, so a large
query grows until the operating system kills the process. Both settings are needed
together: with a limit and nowhere to spill, a query that exceeds the limit fails.
"""

from __future__ import annotations

from dataclasses import dataclass
from pathlib import Path

DEFAULT_DUCKDB_MEMORY_LIMIT_BYTES = 1_073_741_824
"""1 GiB. Measured: 110 million rows peak at 1.69 GB of process memory under this cap."""

DUCKDB_TEMP_DIRECTORY = "duckdb-temp"


@dataclass(frozen=True)
class DuckdbLimits:
    memory_limit_bytes: int
    temp_directory: Path

    @classmethod
    def under(cls, root: Path) -> DuckdbLimits:
        """The defaults for a deployment that has said nothing about DuckDB."""
        return cls(DEFAULT_DUCKDB_MEMORY_LIMIT_BYTES, root / DUCKDB_TEMP_DIRECTORY)

    def settings(self) -> tuple[tuple[str, str], ...]:
        """Bytes rather than DuckDB's "1GB" spelling everywhere else, so no package
        outside the two that open a connection has to know DuckDB's format."""
        return (
            ("memory_limit", f"{self.memory_limit_bytes}B"),
            ("temp_directory", self.temp_directory.as_posix()),
        )
