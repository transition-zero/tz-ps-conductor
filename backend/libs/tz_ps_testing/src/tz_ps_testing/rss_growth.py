"""The RSS of a child process, because ``tracemalloc`` does not see what numpy and DuckDB hold."""

from __future__ import annotations

import json
import threading
import time
from dataclasses import dataclass

import psutil

_SAMPLE_SECONDS = 0.001


class PeakRssSampler:
    """psutil reads the RSS at one moment and not its peak, so a thread reads it often."""

    def __init__(self) -> None:
        self._process = psutil.Process()
        self._is_stopped = threading.Event()
        self.peak = self.read_rss()
        self._thread = threading.Thread(target=self._update_peak_until_stopped, daemon=True)

    def read_rss(self) -> int:
        return int(self._process.memory_info().rss)

    def start(self) -> None:
        self._thread.start()

    def stop(self) -> int:
        self._is_stopped.set()
        self._thread.join()
        return self.peak

    def _update_peak_until_stopped(self) -> None:
        while not self._is_stopped.is_set():
            self.peak = max(self.peak, self.read_rss())
            time.sleep(_SAMPLE_SECONDS)


@dataclass(frozen=True)
class RssGrowth:
    rss_growth: int
    values_held: int


@dataclass(frozen=True)
class GrowthForEachAddedValue:
    bytes: float
    description: str


def parse_rss_growth(child_output: str) -> RssGrowth:
    """The child's last line is a JSON object with ``rss_before``, ``rss_peak`` and
    ``values_held``."""
    measured = json.loads(child_output.splitlines()[-1])
    return RssGrowth(measured["rss_peak"] - measured["rss_before"], measured["values_held"])


def calculate_growth_for_each_added_value(
    call: str, small: RssGrowth, large: RssGrowth
) -> GrowthForEachAddedValue:
    """Two sizes, each in a child process of its own, so the fixed cost of the process does not
    count."""
    per_value = (large.rss_growth - small.rss_growth) / (large.values_held - small.values_held)
    return GrowthForEachAddedValue(
        per_value,
        f"{call} of {small.values_held} values grew the RSS by {small.rss_growth} bytes and "
        f"of {large.values_held} by {large.rss_growth}: {per_value:.1f} bytes for each "
        f"added value",
    )
