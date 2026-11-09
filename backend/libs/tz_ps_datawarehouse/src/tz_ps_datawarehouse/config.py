"""Where stored state lives: one root path, from which every database under it
derives. A caller needing its own database under the same root asks ``build_url()``
for it rather than composing a URL itself, since the scheme follows ``kind``."""

from __future__ import annotations

from enum import StrEnum
from pathlib import Path
from typing import Any, ClassVar, Literal

from pydantic import Field, SerializeAsAny, ValidationInfo, field_validator, model_validator
from tz_ps_models import Config

from tz_ps_datawarehouse.backends import get_backend
from tz_ps_datawarehouse.duckdb_limits import (
    DEFAULT_DUCKDB_MEMORY_LIMIT_BYTES,
    DUCKDB_TEMP_DIRECTORY,
    DuckdbLimits,
)
from tz_ps_datawarehouse.warehouse_settings import WarehouseSettings

DEFAULT_MAX_INLINE_SERIES_LENGTH = 512
"""Above a multi-year annual series, which is tens of values, and below a year of
hourly values, which is 8760."""

DEFAULT_ROOT_PATH = "~/tz-ps-composer"
STATE_DIRECTORY = "state"
OBJECT_STORE_DIRECTORY = "objects"
JOBS_DATABASE = "jobs"
MOVED_KEYS: dict[str, str] = {
    "git_path": "git_path",
    "warehouse_url": "url",
    "keyframe_interval": "keyframe_interval",
    "postgresql_limits": "limits",
    "deleted_networks_cron": "deleted_networks_cron",
}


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

    # After warehouse_kind, whose validated value the settings validator reads from info.data.
    warehouse_settings: SerializeAsAny[WarehouseSettings] = Field(
        default_factory=dict, validate_default=True
    )
    """The settings only the kind of ``warehouse_kind`` reads, parsed by its backend's
    ``settings_type``."""

    root_path: str = DEFAULT_ROOT_PATH

    max_inline_series_length: int = DEFAULT_MAX_INLINE_SERIES_LENGTH
    """Longer than this and a series is stored as parquet beside the network document.

    Read on the way in only, so lowering or raising it never disturbs what is already
    stored: a series takes the new form the next time its network is saved."""

    duckdb_memory_limit_bytes: int = DEFAULT_DUCKDB_MEMORY_LIMIT_BYTES
    """How much memory a query over a version's parquet may use before it writes to
    disk instead. Lower it on a small machine; a query then takes longer rather than
    failing."""

    @model_validator(mode="before")
    @classmethod
    def _validate_no_moved_key(cls, raw: Any) -> Any:
        moved = sorted(MOVED_KEYS.keys() & raw.keys()) if isinstance(raw, dict) else []
        if moved:
            raise ValueError(
                "; ".join(
                    f"storage.{old} moved to storage.warehouse_settings.{MOVED_KEYS[old]}"
                    for old in moved
                )
            )
        return raw

    @field_validator("warehouse_kind")
    @classmethod
    def _validate_warehouse_kind(cls, kind: str) -> str:
        get_backend(kind)
        return kind

    @field_validator("warehouse_settings", mode="before")
    @classmethod
    def _validate_warehouse_settings(cls, raw: object, info: ValidationInfo) -> object:
        if "warehouse_kind" not in info.data:
            return WarehouseSettings()
        kind = info.data["warehouse_kind"]
        backend = get_backend(kind)
        if not hasattr(backend, "settings_type"):
            raise ValueError(f"the {kind} warehouse backend declares no settings_type")
        settings_type = backend.settings_type
        if isinstance(raw, settings_type):
            return raw
        return settings_type.model_validate(raw)

    def get_warehouse_settings[T: WarehouseSettings](self, settings_type: type[T]) -> T:
        if not isinstance(self.warehouse_settings, settings_type):
            raise TypeError(
                f"the {self.warehouse_kind} warehouse holds "
                f"{type(self.warehouse_settings).__name__}, not {settings_type.__name__}"
            )
        return self.warehouse_settings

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
