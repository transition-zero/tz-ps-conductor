"""Where stored state lives: one root path, from which every database under it
derives. A caller needing its own database under the same root asks ``url_for()``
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
from tz_ps_datawarehouse.series_placement import (
    DEFAULT_MAX_INLINE_SERIES_LENGTH,
    LengthThreshold,
)

DEFAULT_ROOT_PATH = "~/tz_ps_composer"
STATE_DIRECTORY = "state"
HANDOVER_DIRECTORY = "handover"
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
    """Keeping every version is what a solve needs: a run writes its results as a version
    that is deliberately not the latest, and NON_VERSIONED has nowhere to put it.

    Switching is not one way. A git warehouse also writes each current version as a plain
    record at the paths NON_VERSIONED reads, so setting this back reads what is already on
    disk - keeping every network at its current version and dropping the history."""

    root_path: str = DEFAULT_ROOT_PATH

    max_inline_series_length: int = DEFAULT_MAX_INLINE_SERIES_LENGTH
    """Longer than this and a series is stored as parquet beside the network document.

    Read on the way in only, so lowering or raising it never disturbs what is already
    stored: a series takes the new form the next time its network is saved."""

    duckdb_memory_limit_bytes: int = DEFAULT_DUCKDB_MEMORY_LIMIT_BYTES
    """How much memory a query over a version's parquet may use before it writes to
    disk instead.

    A property of the machine this deployment runs on, which is why it sits beside
    ``kind``. Lower it on a small machine; a query then takes longer rather than
    failing."""

    def series_placement(self) -> LengthThreshold:
        return LengthThreshold(longer_than=self.max_inline_series_length)

    def duckdb_limits(self) -> DuckdbLimits:
        return DuckdbLimits(self.duckdb_memory_limit_bytes, self.duckdb_temp_path())

    def resolved_root_path(self) -> Path:
        return Path(self.root_path).expanduser()

    def state_path(self) -> Path:
        return self.resolved_root_path() / STATE_DIRECTORY

    def duckdb_temp_path(self) -> Path:
        return self.resolved_root_path() / DUCKDB_TEMP_DIRECTORY

    def handover_path(self) -> Path:
        """Where a solve writes its bulk series before the warehouse takes them.

        Derived from ``root_path`` and configured by nobody: a path an operator has to
        set is a way to get a deployment wrong, and no remote solver needs one yet.
        This is durable state, not a temporary directory - a publish that failed leaves
        its handover here so the work can be published again without solving again.
        """
        return self.resolved_root_path() / HANDOVER_DIRECTORY

    def jobs_url(self) -> str:
        return self.url_for(JOBS_DATABASE)

    def url_for(self, database: str) -> str:
        # as_posix, or the url carries backslashes on Windows.
        return f"sqlite:///{(self.state_path() / f'{database}.sqlite').as_posix()}"
