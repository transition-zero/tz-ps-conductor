"""Measures what importing a network file costs, one stage at a time.

Test-side only. It measures the two halves of ``Network.import_file`` separately -
reading the file into a framework object, then translating that into a composer
model - by calling the same two public pieces that method calls. A single total
would hide a regression in one behind the other.

Peak memory is the ``tracemalloc`` peak for each stage's own block rather than
process RSS. RSS would charge everything the read stage retained to the translate
stage, because the loaded framework object is still alive while translation runs.
``tracemalloc`` counts only what each block allocated, and is deterministic enough
to compare between runs, which is the point of recording a baseline at all.
"""

from __future__ import annotations

import hashlib
import os
import platform
import time
import tracemalloc
from collections.abc import Callable
from dataclasses import dataclass
from functools import partial
from pathlib import Path
from typing import TypeVar

from tz_ps_composer.dependencies import get_file_loader
from tz_ps_composer.network import Network

T = TypeVar("T")


@dataclass(frozen=True)
class StageMeasurement:
    seconds: float
    peak_bytes: int

    @property
    def peak_mib(self) -> float:
        return self.peak_bytes / (1024 * 1024)


@dataclass(frozen=True)
class FixtureIdentity:
    """What was measured. A name alone does not identify a file, and a baseline
    read against a different file is worse than no baseline."""

    name: str
    size_bytes: int
    sha256: str

    @classmethod
    def of(cls, path: Path) -> FixtureIdentity:
        return cls(
            name=path.name,
            size_bytes=path.stat().st_size,
            sha256=hashlib.sha256(path.read_bytes()).hexdigest(),
        )


@dataclass(frozen=True)
class MachineSpec:
    """Where it was measured. Stdlib only - a measurement helper is not worth a
    dependency, and these are the fields that explain a difference between runs."""

    platform: str
    processor: str
    python_version: str
    cpu_count: int

    @classmethod
    def here(cls) -> MachineSpec:
        return cls(
            platform=platform.platform(),
            processor=platform.processor() or platform.machine(),
            python_version=platform.python_version(),
            cpu_count=os.cpu_count() or 1,
        )


@dataclass(frozen=True)
class ImportMeasurement:
    read: StageMeasurement
    translate: StageMeasurement
    read_samples: tuple[float, ...]
    translate_samples: tuple[float, ...]
    repetitions: int
    fixture: FixtureIdentity
    machine: MachineSpec
    network: Network

    @property
    def total_seconds(self) -> float:
        return self.read.seconds + self.translate.seconds

    def describe(self) -> str:
        return "\n".join(
            [
                f"{self.fixture.name} ({self.fixture.size_bytes / 1e6:.1f} MB, "
                f"sha256 {self.fixture.sha256[:12]}...)",
                f"  read      {self.read.seconds:.3f}s  peak {self.read.peak_mib:.1f} MiB",
                f"  translate {self.translate.seconds:.3f}s  "
                f"peak {self.translate.peak_mib:.1f} MiB",
                f"  total     {self.total_seconds:.3f}s",
                f"  best of {self.repetitions} on {self.machine.platform}, "
                f"python {self.machine.python_version}, {self.machine.cpu_count} cpus",
            ]
        )


def _timed(work: Callable[[], T]) -> tuple[T, float]:
    """Run `work` and return its result with the seconds it took.

    ``perf_counter`` rather than ``time.time``: it is monotonic, so a clock adjustment
    mid-run cannot produce a negative duration.
    """
    started = time.perf_counter()
    result = work()
    return result, time.perf_counter() - started


def _peak_bytes(work: Callable[[], T]) -> tuple[T, int]:
    """Run `work` and return its result with the tracemalloc peak it allocated.

    A separate pass from the timing one: tracing every allocation costs several times
    the untraced run, so a duration measured with it on is not comparable to a real
    import - which is the only thing this module exists to produce.

    Tracing is left as it was found. Stopping it unconditionally would switch off a
    caller's own tracing partway through.
    """
    already_tracing = tracemalloc.is_tracing()
    if not already_tracing:
        tracemalloc.start()
    try:
        # The peak is an absolute high-water mark, not a delta. Resetting it drops it
        # to whatever is currently held, and the difference from there is what this
        # block cost - without both steps, a caller already holding memory has all of
        # it charged here and every stage reports the same figure.
        tracemalloc.reset_peak()
        held_before, _ = tracemalloc.get_traced_memory()
        result = work()
        _, high_water = tracemalloc.get_traced_memory()
        peak = max(0, high_water - held_before)
    finally:
        if not already_tracing:
            tracemalloc.stop()
    return result, peak


def measure_import(framework: str, path: Path | str, repetitions: int = 3) -> ImportMeasurement:
    """Import `path` `repetitions` times, reporting the fastest run of each stage.

    The fastest is reported rather than the mean because a slow run means the machine
    was busy, not that the code was slower; the mean would fold that noise into the
    baseline. Every sample is kept so the spread stays visible.
    """
    if repetitions < 1:
        raise ValueError(f"repetitions must be at least 1, not {repetitions}")

    resolved = Path(path)
    read_seconds: list[float] = []
    translate_seconds: list[float] = []
    network: Network | None = None

    loader = get_file_loader(framework)
    for _ in range(repetitions):
        loaded, seconds = _timed(partial(loader, resolved))
        read_seconds.append(seconds)

        network, seconds = _timed(partial(Network.import_network, framework, loaded))
        translate_seconds.append(seconds)

    # Memory in its own pass, once, for the reason given on `_peak_bytes`.
    loaded, read_peak = _peak_bytes(partial(loader, resolved))
    network, translate_peak = _peak_bytes(partial(Network.import_network, framework, loaded))

    assert network is not None  # repetitions >= 1, so the loop ran
    return ImportMeasurement(
        read=StageMeasurement(min(read_seconds), read_peak),
        translate=StageMeasurement(min(translate_seconds), translate_peak),
        read_samples=tuple(read_seconds),
        translate_samples=tuple(translate_seconds),
        repetitions=repetitions,
        fixture=FixtureIdentity.of(resolved),
        machine=MachineSpec.here(),
        network=network,
    )
