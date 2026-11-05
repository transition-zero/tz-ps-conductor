"""Where stored state lives: one root path, from which every database under it
derives. A caller needing its own database under the same root asks ``build_url()``
for it rather than composing a URL itself, since the scheme follows ``kind``."""

from __future__ import annotations

from enum import StrEnum
from pathlib import Path
from typing import ClassVar, Literal, Self
from urllib.parse import urlsplit, urlunsplit

from pydantic import Field, field_validator, model_validator
from tz_ps_models import Config

from tz_ps_datawarehouse.backends import WarehouseBackend, get_backend, list_backends
from tz_ps_datawarehouse.duckdb_limits import (
    DEFAULT_DUCKDB_MEMORY_LIMIT_BYTES,
    DUCKDB_TEMP_DIRECTORY,
    DuckdbLimits,
)
from tz_ps_datawarehouse.postgresql_limits import PostgresqlLimits

DEFAULT_MAX_INLINE_SERIES_LENGTH = 512
"""Above a multi-year annual series, which is tens of values, and below a year of
hourly values, which is 8760."""

DEFAULT_ROOT_PATH = "~/tz-ps-composer"
STATE_DIRECTORY = "state"
OBJECT_STORE_DIRECTORY = "objects"
JOBS_DATABASE = "jobs"
POSTGRESQL_SCHEME = "postgresql+asyncpg"
LIBPQ_SCHEME = "postgresql"
DEFAULT_KEYFRAME_INTERVAL = 50
DEFAULT_DELETED_NETWORKS_CRON = "0 */5 * * * *"


class WarehouseKind(StrEnum):
    """The kinds this package's own backends declare. Another package can announce more."""

    # Spelt out rather than auto(), which would lowercase the member name.
    NON_VERSIONED = "NON_VERSIONED"
    GIT = "GIT"
    POSTGRESQL = "POSTGRESQL"


class StorageConfig(Config):
    key: ClassVar[str] = "storage"

    kind: Literal["local"] = "local"
    warehouse_kind: str = WarehouseKind.GIT.value
    """The ``kind`` that one installed warehouse backend declares."""

    warehouse_url: str | None = None
    """The database of a ``POSTGRESQL`` warehouse, as ``postgresql+asyncpg://host/name``.

    It must carry no password: the driver reads ``PGPASSWORD`` or a password file."""

    postgresql_limits: PostgresqlLimits = PostgresqlLimits()

    keyframe_interval: int = Field(default=DEFAULT_KEYFRAME_INTERVAL, ge=1)
    """How many changed rows a ``POSTGRESQL`` warehouse lets a version's read apply past
    its nearest keyframe. Lower, and an old version reads faster and each keyframe costs
    another copy of the rows in a version."""

    deleted_networks_cron: str = DEFAULT_DELETED_NETWORKS_CRON
    """When a ``POSTGRESQL`` warehouse removes the rows of deleted networks, as a cron
    expression of six fields, seconds first. A delete only hides a network; its storage
    stays in use until then."""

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

    @field_validator("warehouse_kind")
    @classmethod
    def _validate_warehouse_kind(cls, kind: str) -> str:
        get_backend(kind)
        return kind

    @model_validator(mode="after")
    def _validate_keys_of_the_kind(self) -> Self:
        backend = get_backend(self.warehouse_kind)
        for key in sorted(self._list_keys_set()):
            _validate_key_is_read_by(backend, key)
        backend.validate_storage(self)
        return self

    def _list_keys_set(self) -> list[str]:
        return [key for key in self.model_fields_set if getattr(self, key) is not None]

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


def _validate_key_is_read_by(backend: WarehouseBackend, key: str) -> None:
    """A key that no backend claims is shared, so every kind reads it."""
    owners = [other.kind for other in list_backends() if key in other.storage_keys]
    if owners and key not in backend.storage_keys:
        raise ValueError(f"{key} is read only when warehouse_kind is {' or '.join(owners)}")
