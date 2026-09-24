"""Where stored state lives: one root path, from which every database under it
derives. A caller needing its own database under the same root asks ``build_url()``
for it rather than composing a URL itself, since the scheme follows ``kind``."""

from __future__ import annotations

from enum import StrEnum
from pathlib import Path
from typing import ClassVar, Literal

from tz_ps_models import Config

from tz_ps_datawarehouse.duckdb_limits import (
    DEFAULT_DUCKDB_MEMORY_LIMIT_BYTES,
    DUCKDB_TEMP_DIRECTORY,
    DuckdbLimits,
)

DEFAULT_MAX_INLINE_SERIES_LENGTH = 512
"""Above a multi-year annual series, which is tens of values, and below a year of
hourly values, which is 8760."""

DEFAULT_ROOT_PATH = "~/tz_ps_composer"
STATE_DIRECTORY = "state"
OBJECT_STORE_DIRECTORY = "objects"
JOBS_DATABASE = "jobs"


class WarehouseKind(StrEnum):
    # Spelt out rather than auto(), which would lowercase the member name.
    NON_VERSIONED = "NON_VERSIONED"
    GIT = "GIT"


class StorageConfig(Config):
    key: ClassVar[str] = "storage"

    kind: Literal["local"] = "local"
    # A directory for a local deployment; a server DSN once Postgres exists.
    warehouse_kind: WarehouseKind = WarehouseKind.GIT

    root_path: str = DEFAULT_ROOT_PATH

    max_inline_series_length: int = DEFAULT_MAX_INLINE_SERIES_LENGTH
    """Longer than this and a series is stored as parquet beside the network document.

    Read on the way in only, so lowering or raising it never disturbs what is already
    stored: a series takes the new form the next time its network is saved."""

    duckdb_memory_limit_bytes: int = DEFAULT_DUCKDB_MEMORY_LIMIT_BYTES
    """How much memory a query over a version's parquet may use before it writes to
    disk instead. Lower it on a small machine; a query then takes longer rather than
    failing."""

    @property
    def duckdb_limits(self) -> DuckdbLimits:
        temp_directory = self.resolved_root_path / DUCKDB_TEMP_DIRECTORY
        return DuckdbLimits(self.duckdb_memory_limit_bytes, temp_directory)

    @property
    def resolved_root_path(self) -> Path:
        return Path(self.root_path).expanduser()

    @property
    def state_path(self) -> Path:
        return self.resolved_root_path / STATE_DIRECTORY

    @property
    def object_store_path(self) -> Path:
        """Not the storage root itself: a key would then address the jobs database."""
        return self.resolved_root_path / OBJECT_STORE_DIRECTORY

    @property
    def jobs_url(self) -> str:
        return self.build_url(JOBS_DATABASE)

    def build_url(self, database: str) -> str:
        # as_posix, or the url carries backslashes on Windows.
        return f"sqlite:///{(self.state_path / f'{database}.sqlite').as_posix()}"
