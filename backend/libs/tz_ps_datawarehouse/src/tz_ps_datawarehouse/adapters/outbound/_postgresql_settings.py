from __future__ import annotations

from dataclasses import dataclass
from datetime import timedelta

from tz_ps_ports import ObjectStore

from tz_ps_datawarehouse.duckdb_limits import DuckdbLimits


@dataclass(frozen=True)
class PostgresqlSettings:
    url: str
    limits: DuckdbLimits
    keyframe_interval: int
    archive_after: timedelta
    object_store: ObjectStore
    """Where the archive writes the numbers it moves out of the database."""
