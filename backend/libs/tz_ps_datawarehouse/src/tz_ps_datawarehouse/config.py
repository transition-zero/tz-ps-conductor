"""Where stored state lives: one root path, from which every database under it
derives. A caller needing its own database under the same root asks ``build_url()``
for it rather than composing a URL itself, since the scheme follows ``kind``."""

from __future__ import annotations

from enum import StrEnum
from pathlib import Path
from typing import ClassVar, Literal, Self
from urllib.parse import urlsplit

from pydantic import Field, model_validator
from tz_ps_models import Config

from tz_ps_datawarehouse.duckdb_limits import (
    DEFAULT_DUCKDB_MEMORY_LIMIT_BYTES,
    DUCKDB_TEMP_DIRECTORY,
    DuckdbLimits,
)

DEFAULT_MAX_INLINE_SERIES_LENGTH = 512
"""Above a multi-year annual series, which is tens of values, and below a year of
hourly values, which is 8760."""

DEFAULT_ROOT_PATH = "~/tz-ps-composer"
STATE_DIRECTORY = "state"
OBJECT_STORE_DIRECTORY = "objects"
JOBS_DATABASE = "jobs"
POSTGRESQL_SCHEME = "postgresql+asyncpg"
DEFAULT_KEYFRAME_INTERVAL = 50
DEFAULT_ARCHIVE_AFTER_DAYS = 30
SHORTEST_ARCHIVE_AFTER_DAYS = 2
"""A content read renews a version's read time only once that time is a day old, so a
period of one day could move a series that a copy out to parquet still reads."""
_POSTGRESQL_SETTINGS = frozenset({"keyframe_interval", "archive_after_days"})


class WarehouseKind(StrEnum):
    # Spelt out rather than auto(), which would lowercase the member name.
    NON_VERSIONED = "NON_VERSIONED"
    GIT = "GIT"
    POSTGRESQL = "POSTGRESQL"


class StorageConfig(Config):
    key: ClassVar[str] = "storage"

    kind: Literal["local"] = "local"
    warehouse_kind: WarehouseKind = WarehouseKind.GIT

    warehouse_url: str | None = None
    """The database of a ``POSTGRESQL`` warehouse, as ``postgresql+asyncpg://host/name``.

    It must carry no password: the driver reads ``PGPASSWORD`` or a password file."""

    keyframe_interval: int = Field(default=DEFAULT_KEYFRAME_INTERVAL, ge=1)
    """How many changed rows a ``POSTGRESQL`` warehouse lets a version's read apply past
    its nearest keyframe. Lower, and an old version reads faster and each keyframe costs
    another copy of the network's live rows."""

    archive_after_days: int = Field(
        default=DEFAULT_ARCHIVE_AFTER_DAYS, ge=SHORTEST_ARCHIVE_AFTER_DAYS
    )
    """How long a ``POSTGRESQL`` warehouse keeps the numbers of an output series in the
    database after the last content read of each version that holds it. The archive job
    then moves them to the object store, and the next read brings them back."""

    root_path: str = DEFAULT_ROOT_PATH

    max_inline_series_length: int = DEFAULT_MAX_INLINE_SERIES_LENGTH
    """Longer than this and a series is stored as parquet beside the network document.

    Read on the way in only, so lowering or raising it never disturbs what is already
    stored: a series takes the new form the next time its network is saved."""

    duckdb_memory_limit_bytes: int = DEFAULT_DUCKDB_MEMORY_LIMIT_BYTES
    """How much memory a query over a version's parquet may use before it writes to
    disk instead. Lower it on a small machine; a query then takes longer rather than
    failing."""

    @model_validator(mode="after")
    def _validate_warehouse_url(self) -> Self:
        is_postgresql = self.warehouse_kind is WarehouseKind.POSTGRESQL
        if is_postgresql and self.warehouse_url is None:
            raise ValueError("a POSTGRESQL warehouse needs a warehouse_url")
        if self.warehouse_url is None:
            return self
        if not is_postgresql:
            raise ValueError("warehouse_url is read only when warehouse_kind is POSTGRESQL")
        _validate_postgresql_url(self.warehouse_url)
        return self

    @model_validator(mode="after")
    def _validate_postgresql_settings(self) -> Self:
        given = sorted(_POSTGRESQL_SETTINGS & self.model_fields_set)
        if given and self.warehouse_kind is not WarehouseKind.POSTGRESQL:
            raise ValueError(f"{given[0]} is read only when warehouse_kind is POSTGRESQL")
        return self

    @property
    def warehouse_location(self) -> str:
        return self.warehouse_url or str(self.resolved_root_path)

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


def _validate_postgresql_url(url: str) -> None:
    parts = urlsplit(url)
    if parts.scheme != POSTGRESQL_SCHEME:
        raise ValueError(f"warehouse_url must start {POSTGRESQL_SCHEME}://, not {parts.scheme}://")
    if parts.password:
        raise ValueError("warehouse_url must carry no password; set PGPASSWORD instead")
