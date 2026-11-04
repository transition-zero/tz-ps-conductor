"""Where stored state lives: one root path, from which every database under it
derives. A caller needing its own database under the same root asks ``build_url()``
for it rather than composing a URL itself, since the scheme follows ``kind``."""

from __future__ import annotations

from enum import StrEnum
from pathlib import Path
from typing import ClassVar, Literal, Self
from urllib.parse import urlsplit, urlunsplit

from pydantic import Field, model_validator
from tz_ps_models import Config

from tz_ps_datawarehouse.duckdb_limits import (
    DEFAULT_DUCKDB_MEMORY_LIMIT_BYTES,
    DUCKDB_TEMP_DIRECTORY,
    DuckdbLimits,
)
from tz_ps_datawarehouse.postgresql_limits import PostgresqlLimits

DEFAULT_MAX_INLINE_SERIES_LENGTH = 512
"""Above a multi-year annual series, which is tens of values, and below a year of
hourly values, which is 8760."""

DEFAULT_ATTACHMENT_CAP_BYTES = 256_000_000
"""256 MB, chosen from the measured size of the Sienna data RTS-GMLC carries."""

DEFAULT_ROOT_PATH = "~/tz-ps-composer"
STATE_DIRECTORY = "state"
OBJECT_STORE_DIRECTORY = "objects"
JOBS_DATABASE = "jobs"
POSTGRESQL_SCHEME = "postgresql+asyncpg"
LIBPQ_SCHEME = "postgresql"
DEFAULT_KEYFRAME_INTERVAL = 50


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

    postgresql_limits: PostgresqlLimits = PostgresqlLimits()

    keyframe_interval: int = Field(default=DEFAULT_KEYFRAME_INTERVAL, ge=1)
    """How many changed rows a ``POSTGRESQL`` warehouse lets a version's read apply past
    its nearest keyframe. Lower, and an old version reads faster and each keyframe costs
    another copy of the rows in a version."""

    root_path: str = DEFAULT_ROOT_PATH

    git_path: str | None = None
    """The git a ``GIT`` warehouse runs, such as one bundled with the desktop app, in place
    of the one on the path."""

    max_inline_series_length: int = DEFAULT_MAX_INLINE_SERIES_LENGTH
    """Longer than this and a series is stored as parquet beside the network document.

    Read on the way in only, so lowering or raising it never disturbs what is already
    stored: a series takes the new form the next time its network is saved."""

    duckdb_memory_limit_bytes: int = DEFAULT_DUCKDB_MEMORY_LIMIT_BYTES
    """How much memory a query over a version's parquet may use before it writes to
    disk instead. Lower it on a small machine; a query then takes longer rather than
    failing."""

    attachment_cap_bytes: int = Field(default=DEFAULT_ATTACHMENT_CAP_BYTES, ge=0)
    """The most bytes one network version's attachments may hold in total. Checked only
    when a save adds or changes an attachment, so lowering it never makes a stored
    network unsavable."""

    @model_validator(mode="after")
    def _validate_warehouse_url(self) -> Self:
        match self.warehouse_kind, self.warehouse_url:
            case WarehouseKind.POSTGRESQL, None:
                raise ValueError("a POSTGRESQL warehouse needs a warehouse_url")
            case WarehouseKind.POSTGRESQL, str() as url:
                _validate_postgresql_url(url)
            case _, str():
                raise ValueError("warehouse_url is read only when warehouse_kind is POSTGRESQL")
        return self

    @model_validator(mode="after")
    def _validate_keyframe_interval(self) -> Self:
        is_postgresql = self.warehouse_kind is WarehouseKind.POSTGRESQL
        if not is_postgresql and "keyframe_interval" in self.model_fields_set:
            raise ValueError("keyframe_interval is read only when warehouse_kind is POSTGRESQL")
        return self

    @model_validator(mode="after")
    def _validate_postgresql_limits(self) -> Self:
        is_postgresql = self.warehouse_kind is WarehouseKind.POSTGRESQL
        if not is_postgresql and "postgresql_limits" in self.model_fields_set:
            raise ValueError("postgresql_limits is read only when warehouse_kind is POSTGRESQL")
        return self

    @model_validator(mode="after")
    def _validate_git_path(self) -> Self:
        if self.warehouse_kind is not WarehouseKind.GIT and self.git_path is not None:
            raise ValueError("git_path is read only when warehouse_kind is GIT")
        return self

    @property
    def warehouse_location(self) -> str:
        """For the log, so a URL loses its query string, which can carry a password."""
        if self.warehouse_url is None:
            return str(self.resolved_root_path)
        return urlunsplit(urlsplit(self.warehouse_url)._replace(query=""))

    @property
    def warehouse_libpq_url(self) -> str | None:
        """``warehouse_url`` without asyncpg's driver name, as libpq and psycopg read it."""
        if self.warehouse_url is None:
            return None
        # Not urlunsplit, which drops the "//" of a Unix socket URL that names no host.
        _, _, rest = self.warehouse_url.partition(":")
        return f"{LIBPQ_SCHEME}:{rest}"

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
    if not parts.path.lstrip("/"):
        raise ValueError(
            f"warehouse_url must name its database, as {POSTGRESQL_SCHEME}://host/name"
        )
