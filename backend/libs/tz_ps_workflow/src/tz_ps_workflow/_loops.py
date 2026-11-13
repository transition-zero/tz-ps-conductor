from __future__ import annotations

from dataclasses import dataclass
from enum import StrEnum


class OnLimit(StrEnum):
    """At its pass limit, a ``STOP`` loop ends the run as not converged, and a ``CONTINUE``
    loop gives a ``LoopResult`` to the steps after it."""

    STOP = "stop"
    CONTINUE = "continue"


@dataclass(frozen=True)
class Finished[T]:
    value: T


@dataclass(frozen=True)
class NextPass[T]:
    value: T


@dataclass(frozen=True)
class LoopResult[T]:
    """``value`` is the last pass's ``NextPass`` value when ``is_converged`` is False."""

    value: T
    is_converged: bool
