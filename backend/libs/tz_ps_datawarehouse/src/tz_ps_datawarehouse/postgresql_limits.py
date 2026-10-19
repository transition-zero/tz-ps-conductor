from __future__ import annotations

from pydantic import BaseModel, ConfigDict, Field


class PostgresqlLimits(BaseModel):
    model_config = ConfigDict(extra="forbid", frozen=True)

    pool_size: int = Field(default=10, ge=1)
    """The connections kept open while idle, few enough that several processes fit under
    PostgreSQL's default ``max_connections`` of 100."""

    max_overflow: int = Field(default=40, ge=0)
    """The pool then holds 50 in a burst: one for each of AnyIO's 40 worker threads, and 10
    for the runner's workers."""

    connect_timeout_seconds: float = Field(default=10.0, gt=0)
    """asyncpg's own default is 60 seconds."""

    command_timeout_seconds: float = Field(default=60.0, gt=0)
    """Longer than any one statement a warehouse call sends, so it ends only a statement that
    waits on a lock or on a lost server; the test of a pooled connection before use obeys it
    too."""

    call_timeout_seconds: float = Field(default=300.0, gt=0)
    """The limit of one call of the sync form, which ends a call that waits on something the
    driver's own limits do not cover."""
