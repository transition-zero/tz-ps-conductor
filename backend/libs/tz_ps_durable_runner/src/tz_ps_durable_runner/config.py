from __future__ import annotations

from dataclasses import dataclass
from typing import ClassVar

from pydantic import Field
from tz_ps_datawarehouse import LogCap
from tz_ps_models import Config
from tz_ps_ports import DEFAULT_LOG_POLL_SECONDS

_DEFAULT_LOG_CAP = LogCap()


@dataclass(frozen=True)
class RetryPolicy:
    """Pickled into the workflow's inputs at enqueue, so a replay keeps the submitting
    job's policy and moving or renaming this class strands whatever is in flight."""

    max_attempts: int
    backoff_seconds: float
    backoff_rate: float

    def is_final_attempt(self, attempt: int) -> bool:
        """``attempt`` counts from 1."""
        return attempt == self.max_attempts

    def calculate_backoff_seconds(self, attempt: int) -> float:
        return self.backoff_seconds * (self.backoff_rate ** (attempt - 1))


class DurableConfig(Config):
    key: ClassVar[str] = "durable"

    worker_concurrency: int = Field(default=2, ge=1)
    import_concurrency: int = Field(default=2, ge=1)
    max_attempts: int = Field(default=3, ge=1)
    backoff_seconds: float = Field(default=2.0, ge=0.0)
    backoff_rate: float = Field(default=2.0, ge=1.0)

    # Longer than the solve's waits above: those wait out a licence server refusing a
    # connection, these wait out a full disk.
    storage_max_attempts: int = Field(default=3, ge=1)
    storage_backoff_seconds: float = Field(default=5.0, ge=0.0)
    storage_backoff_rate: float = Field(default=3.0, ge=1.0)

    log_head_lines: int = Field(default=_DEFAULT_LOG_CAP.head_lines, ge=0)
    log_tail_lines: int = Field(default=_DEFAULT_LOG_CAP.tail_lines, ge=1)
    log_poll_seconds: float = Field(default=DEFAULT_LOG_POLL_SECONDS, gt=0.0)

    cancel_poll_seconds: float = Field(default=1.0, gt=0.0)

    @property
    def retry_policy(self) -> RetryPolicy:
        return RetryPolicy(self.max_attempts, self.backoff_seconds, self.backoff_rate)

    @property
    def storage_retry_policy(self) -> RetryPolicy:
        return RetryPolicy(
            self.storage_max_attempts, self.storage_backoff_seconds, self.storage_backoff_rate
        )

    @property
    def log_cap(self) -> LogCap:
        return LogCap(self.log_head_lines, self.log_tail_lines)
