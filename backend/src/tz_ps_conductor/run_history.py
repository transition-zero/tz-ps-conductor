from __future__ import annotations

from collections.abc import Mapping
from datetime import timedelta
from enum import StrEnum
from typing import ClassVar, Final

from pydantic import Field
from tz_ps_models import Config, RunRetention

_KEPT_DAYS: Final = 30

_DEFAULT_SWEEP_SECONDS: Final = 3600.0


class Plan(StrEnum):
    FREE = "free"
    PAID = "paid"


class RunHistoryConfig(Config):
    """A server with no ``run_history`` key has the free plan, so a key an operator forgets
    never gives more than the free plan keeps."""

    key: ClassVar[str] = "run_history"

    plan: Plan = Plan.FREE
    sweep_seconds: float = Field(default=_DEFAULT_SWEEP_SECONDS, gt=0.0)


RETENTION_BY_PLAN: Final[Mapping[Plan, RunRetention]] = {
    Plan.FREE: RunRetention(kept_for=timedelta(days=_KEPT_DAYS), keeps_earlier_runs=False),
    Plan.PAID: RunRetention(kept_for=timedelta(days=_KEPT_DAYS), keeps_earlier_runs=True),
}
