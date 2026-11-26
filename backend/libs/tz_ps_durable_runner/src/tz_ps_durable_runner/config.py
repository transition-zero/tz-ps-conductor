from __future__ import annotations

from dataclasses import dataclass
from typing import ClassVar, Self

from pydantic import Field, model_validator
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

    # Each process writes a heartbeat this often, and a live process takes over the runs
    # of a process whose last heartbeat is older than the limit, so a laptop's short sleep
    # is safe.
    heartbeat_seconds: float = Field(default=10.0, gt=0.0)
    takeover_seconds: float = Field(default=300.0, gt=0.0)

    # The least-recently-used cache of a run's step outputs. The take-over loop sweeps every
    # output_sweep_seconds, and deletes the outputs of each ended run that nobody used for
    # step_output_days.
    # The upper bound keeps the sweep's limit after year 1, so a value meant to keep the
    # outputs for ever is refused instead of making every sweep raise OverflowError.
    step_output_days: float = Field(default=7.0, gt=0.0, le=700_000.0)
    output_sweep_seconds: float = Field(default=3600.0, gt=0.0)

    @model_validator(mode="after")
    def _validate_takeover_after_heartbeats(self) -> Self:
        if self.takeover_seconds <= self.heartbeat_seconds:
            raise ValueError(
                "takeover_seconds must be longer than heartbeat_seconds, or a live process "
                "reads as stopped between two of its heartbeats"
            )
        return self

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
