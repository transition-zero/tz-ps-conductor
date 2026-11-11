from __future__ import annotations

from urllib.parse import urlsplit, urlunsplit

from pydantic import Field, field_validator

from tz_ps_datawarehouse.postgresql_limits import PostgresqlLimits
from tz_ps_datawarehouse.warehouse_settings import WarehouseSettings

POSTGRESQL_SCHEME = "postgresql+asyncpg"
LIBPQ_SCHEME = "postgresql"
DEFAULT_KEYFRAME_INTERVAL = 50
DEFAULT_DELETED_NETWORKS_CRON = "0 0 * * * *"


class PostgresqlSettings(WarehouseSettings):
    url: str
    """The database, as ``postgresql+asyncpg://host/name``.

    It must carry no password: the driver reads ``PGPASSWORD`` or a password file."""

    keyframe_interval: int = Field(default=DEFAULT_KEYFRAME_INTERVAL, ge=1)
    """How many changed rows a version's read may apply past its nearest keyframe. Lower,
    and an old version reads faster and each keyframe costs another copy of the rows in a
    version."""

    limits: PostgresqlLimits = PostgresqlLimits()

    deleted_networks_cron: str = DEFAULT_DELETED_NETWORKS_CRON
    """When the rows of deleted networks are removed, as a cron expression of six fields,
    seconds first. A delete only hides a network; its storage stays in use until then."""

    @field_validator("deleted_networks_cron")
    @classmethod
    def _validate_deleted_networks_cron(cls, cron: str) -> str:
        # Imported here: discovery imports this module, and croniter is in the postgresql extra.
        from croniter import croniter

        if not croniter.is_valid(cron, second_at_beginning=True):
            raise ValueError(f"deleted_networks_cron is not a cron expression: {cron!r}")
        return cron

    @field_validator("url")
    @classmethod
    def _validate_url(cls, url: str) -> str:
        parts = urlsplit(url)
        if parts.scheme != POSTGRESQL_SCHEME:
            raise ValueError(f"url must start {POSTGRESQL_SCHEME}://, not {parts.scheme}://")
        if parts.password:
            raise ValueError("url must carry no password; set PGPASSWORD instead")
        if not parts.path.lstrip("/"):
            raise ValueError(f"url must name its database, as {POSTGRESQL_SCHEME}://host/name")
        return url

    @property
    def location(self) -> str:
        """For the log, so the URL loses its query string, which can carry a password."""
        return urlunsplit(urlsplit(self.url)._replace(query=""))

    @property
    def libpq_url(self) -> str:
        """The URL without asyncpg's driver name, as libpq and psycopg read it."""
        # Not urlunsplit, which drops the "//" of a Unix socket URL that names no host.
        _, _, rest = self.url.partition(":")
        return f"{LIBPQ_SCHEME}:{rest}"
