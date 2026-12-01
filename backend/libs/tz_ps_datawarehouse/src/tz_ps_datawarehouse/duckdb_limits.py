"""How much memory DuckDB may use, and where it puts what does not fit.

Left alone, DuckDB's ``memory_limit`` is about 80% of the machine's memory, so a large
query grows until the operating system kills the process. Both settings are needed
together: with a limit and nowhere to spill, a query that exceeds the limit fails.
"""

from __future__ import annotations

from dataclasses import dataclass
from pathlib import Path

from tz_ps_duckdb_filesystem import build_connection_settings

DEFAULT_DUCKDB_MEMORY_LIMIT_BYTES = 1_073_741_824
"""1 GiB. Measured: 110 million rows peak at 1.69 GB of process memory under this cap."""

DUCKDB_TEMP_DIRECTORY = "duckdb-temp"


@dataclass(frozen=True)
class DuckdbLimits:
    memory_limit_bytes: int
    temp_directory: Path

    @classmethod
    def build_default(cls, root: Path) -> DuckdbLimits:
        return cls(DEFAULT_DUCKDB_MEMORY_LIMIT_BYTES, root / DUCKDB_TEMP_DIRECTORY)

    def build_statements_in(self, spilling: Path) -> tuple[str, ...]:
        """The statements a connection opens with, spilling into ``spilling``.

        Each connection needs a spill directory of its own, under ``temp_directory``. Two
        that share one write the same file names, so one answers "Corrupt temporary file"
        or fails to remove a block while the other still runs.

        Whole statements, not pairs, because every caller would otherwise quote the value
        itself and a storage root holding a quotation mark would break the one that forgot.

        The quoting is an adapter's, and importing this package must load no driver, so it
        arrives inside the call as every other adapter import in this package does.
        """
        from tz_ps_datawarehouse.adapters.outbound._sql import encode_sql_literal

        return tuple(
            f"SET {setting}={encode_sql_literal(value)}"
            for setting, value in build_connection_settings(self.memory_limit_bytes, spilling)
        )
