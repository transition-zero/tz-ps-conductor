from __future__ import annotations

from typing import ClassVar

from pydantic import Field
from tz_ps_models import Config


class DurableConfig(Config):
    key: ClassVar[str] = "durable"

    worker_concurrency: int = Field(default=4, ge=1)
    max_attempts: int = Field(default=3, ge=1)
    backoff_seconds: float = Field(default=2.0, ge=0.0)
    backoff_rate: float = Field(default=2.0, ge=1.0)
