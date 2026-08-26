from __future__ import annotations

from dataclasses import dataclass
from typing import ClassVar

from pydantic import Field
from tz_ps_models import Config


@dataclass(frozen=True)
class RetryPolicy:
    """Pickled into the workflow's inputs at enqueue, so a replay keeps the submitting
    job's policy and moving or renaming this class strands whatever is in flight."""

    max_attempts: int
    backoff_seconds: float
    backoff_rate: float

    def is_final_attempt(self, attempt: int) -> bool:
        """``attempt`` counts from 1, so ``run_solve``'s loop is ``range(1, n + 1)``."""
        return attempt == self.max_attempts

    def backoff_for(self, attempt: int) -> float:
        return self.backoff_seconds * (self.backoff_rate ** (attempt - 1))


class DurableConfig(Config):
    key: ClassVar[str] = "durable"

    worker_concurrency: int = Field(default=4, ge=1)
    max_attempts: int = Field(default=3, ge=1)
    backoff_seconds: float = Field(default=2.0, ge=0.0)
    backoff_rate: float = Field(default=2.0, ge=1.0)

    storage_max_attempts: int = Field(default=3, ge=1)
    storage_backoff_seconds: float = Field(default=5.0, ge=0.0)
    storage_backoff_rate: float = Field(default=3.0, ge=1.0)
    """A second policy, because the first describes a licence server refusing a
    connection and this one describes a full disk. Waiting two seconds three times
    clears the first and never clears the second."""

    def retry_policy(self) -> RetryPolicy:
        return RetryPolicy(self.max_attempts, self.backoff_seconds, self.backoff_rate)

    def storage_retry_policy(self) -> RetryPolicy:
        return RetryPolicy(
            self.storage_max_attempts, self.storage_backoff_seconds, self.storage_backoff_rate
        )
