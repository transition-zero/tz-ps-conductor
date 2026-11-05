"""The runtime's phase markers, and the allowance each stretch between them has.

| Stretch | Allowance | On overrun |
| --- | --- | --- |
| launch to ``solving`` | ``start_up_seconds`` | solver error |
| ``solving`` to ``writing`` | the run's ``time_limit`` plus the grace, else ``maximum_solve_seconds`` | timed out |
| ``writing`` to exit | ``writing_seconds`` | solver error |
"""  # noqa: E501

from __future__ import annotations

import time
from collections.abc import Callable, Iterable
from dataclasses import dataclass, field
from enum import StrEnum
from typing import Final

from tz_ps_models import FailureReason
from tz_ps_ports import RuntimeAllowances, SolveError

PHASE_MARKER: Final = "::phase "


class Phase(StrEnum):
    STARTED = "started"
    BUILT = "built"
    SOLVING = "solving"
    WRITING = "writing"
    DONE = "done"


_BEFORE_SOLVING: Final = frozenset({None, Phase.STARTED, Phase.BUILT})
_AFTER_SOLVING: Final = frozenset({Phase.WRITING, Phase.DONE})


def read_phase(line: str) -> Phase | None:
    if not line.startswith(PHASE_MARKER):
        return None
    try:
        return Phase(line.removeprefix(PHASE_MARKER).strip())
    except ValueError:
        return None


@dataclass
class PhaseWatch:
    allowances: RuntimeAllowances
    time_limit: float | None
    clock: Callable[[], float] = time.monotonic
    phase: Phase | None = None
    since: float = field(init=False)
    """When the stretch the runtime is in began: its launch, or the marker that began it."""

    def __post_init__(self) -> None:
        self.since = self.clock()

    def set_phase_from_lines(self, lines: Iterable[str]) -> None:
        for line in lines:
            phase = read_phase(line)
            if phase is not None:
                self._set_phase(phase)

    def _set_phase(self, phase: Phase) -> None:
        # The start-up allowance counts from the launch, so a marker before solving leaves
        # the clock alone, and so does `done`, which writing's allowance still covers.
        if phase in (Phase.SOLVING, Phase.WRITING):
            self.since = self.clock()
        self.phase = phase

    def find_overrun(self) -> SolveError | None:
        elapsed = self.clock() - self.since
        if self.phase in _BEFORE_SOLVING:
            return _find_start_up_overrun(self.allowances, elapsed)
        if self.phase in _AFTER_SOLVING:
            return _find_writing_overrun(self.allowances, elapsed)
        return _find_solving_overrun(self._find_solving_allowance(), elapsed)

    def _find_solving_allowance(self) -> float | None:
        if self.time_limit is not None:
            return self.time_limit + self.allowances.grace_seconds
        return self.allowances.maximum_solve_seconds


def _find_start_up_overrun(allowances: RuntimeAllowances, elapsed: float) -> SolveError | None:
    if elapsed <= allowances.start_up_seconds:
        return None
    return SolveError(
        FailureReason.SOLVER_ERROR,
        f'the Sienna runtime did not reach "solving" within the start-up allowance of '
        f"{allowances.start_up_seconds:g} s",
    )


def _find_writing_overrun(allowances: RuntimeAllowances, elapsed: float) -> SolveError | None:
    if elapsed <= allowances.writing_seconds:
        return None
    return SolveError(
        FailureReason.SOLVER_ERROR,
        f'the Sienna runtime did not finish "writing" within the writing allowance of '
        f"{allowances.writing_seconds:g} s",
    )


def _find_solving_overrun(allowed: float | None, elapsed: float) -> SolveError | None:
    if allowed is None or elapsed <= allowed:
        return None
    return SolveError(
        FailureReason.TIMED_OUT,
        f"the Sienna runtime was still solving after {allowed:g} s, so it was ended",
    )
