from __future__ import annotations

import logging
import threading
from collections.abc import Callable, Mapping
from datetime import UTC, datetime, timedelta
from enum import StrEnum
from typing import ClassVar, Final

from pydantic import Field
from tz_ps_models import Config, RunRetention

logger = logging.getLogger(__name__)

_KEPT_DAYS: Final = 30

_DEFAULT_SWEEP_SECONDS: Final = 3600.0


class KeptRuns(StrEnum):
    LATEST = "latest"
    EVERY = "every"


class RunHistoryConfig(Config):
    """A server with no ``run_history`` key keeps only the latest run of each workflow, so
    a key an operator forgets never keeps more runs than that."""

    key: ClassVar[str] = "run_history"

    kept_runs: KeptRuns = KeptRuns.LATEST
    sweep_seconds: float = Field(default=_DEFAULT_SWEEP_SECONDS, gt=0.0)


RETENTION_BY_KEPT_RUNS: Final[Mapping[KeptRuns, RunRetention]] = {
    KeptRuns.LATEST: RunRetention(kept_for=timedelta(days=_KEPT_DAYS), keeps_earlier_runs=False),
    KeptRuns.EVERY: RunRetention(kept_for=timedelta(days=_KEPT_DAYS), keeps_earlier_runs=True),
}


_STOP_SECONDS: Final = 5.0


class RunHistorySweep:
    """Sweeps at once and then every ``interval_seconds``, on a daemon thread, until
    ``stop``. A sweep that raises is logged, and the next one runs: the record of each run
    it did not reach is still there, so the next sweep finishes the work."""

    def __init__(self, discard: Callable[[datetime], object], interval_seconds: float) -> None:
        self._discard = discard
        self._interval_seconds = interval_seconds
        self._stopped = threading.Event()
        self._thread = threading.Thread(target=self._run, name="run-history-sweep", daemon=True)

    @property
    def is_running(self) -> bool:
        return self._thread.is_alive()

    def start(self) -> None:
        self._thread.start()

    def stop(self) -> None:
        """A sweep still running when the wait ends outlives every dependency the shutdown
        goes on to stop, so it is logged rather than left silent."""
        self._stopped.set()
        self._thread.join(timeout=_STOP_SECONDS)
        if self._thread.is_alive():
            logger.warning(
                "a run history sweep is still running %.0f seconds after it was stopped",
                _STOP_SECONDS,
            )

    def _run(self) -> None:
        while not self._stopped.is_set():
            try:
                self._discard(datetime.now(UTC))
            except Exception:
                logger.exception("a run history sweep failed")
            self._stopped.wait(self._interval_seconds)
