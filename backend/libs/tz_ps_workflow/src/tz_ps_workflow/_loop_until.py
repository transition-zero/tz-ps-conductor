from __future__ import annotations

import functools
from collections.abc import Callable, Iterator
from contextlib import contextmanager
from dataclasses import dataclass

from tz_ps_workflow._engine import (
    PassLimitReachedError,
    RunCancelledError,
    build_step_key,
    get_active_report,
    set_pass_key,
)
from tz_ps_workflow._loops import Finished, LoopResult, NextPass, OnLimit
from tz_ps_workflow._run_report import RunReport
from tz_ps_workflow.errors import InvalidPassLimitError


def loop_until[T](
    pass_function: Callable[..., Finished[T] | NextPass[T]],
    /,
    *,
    start: T,
    max_passes: int,
    id: str,
    on_limit: OnLimit = OnLimit.STOP,
    **variables: object,
) -> T | LoopResult[T]:
    """Calls ``pass_function`` once for each pass, from pass 1, until it answers ``Finished`` or
    the loop reaches ``max_passes``. The loop has a row of its own in the run's statuses."""
    loop = _Loop(
        build_step_key(id),
        get_active_report(f"the loop {id!r}"),
        functools.partial(pass_function, **variables),
    )
    loop.record_started()
    with loop.record_end():
        _validate_pass_limit(loop.key, max_passes)
        return _build_loop_output(loop, loop.run_passes(start, max_passes), on_limit)


@dataclass(frozen=True)
class _Loop[T]:
    key: str
    report: RunReport
    call_pass: Callable[[T], Finished[T] | NextPass[T]]

    def run_passes(self, start: T, max_passes: int) -> Finished[T] | NextPass[T]:
        """The ``Finished`` of the pass that stopped, or the last pass's ``NextPass``."""
        answer: Finished[T] | NextPass[T] = NextPass(start)
        for pass_number in range(1, max_passes + 1):
            with set_pass_key(self.key, pass_number):
                answer = self.call_pass(answer.value)
            if isinstance(answer, Finished):
                return answer
        return answer

    def record_started(self) -> None:
        self.report.record_step_started(self.key)

    def record_converged(self) -> None:
        self.report.record_step_succeeded(self.key)

    def record_not_converged(self) -> None:
        self.report.record_step_not_converged(self.key)

    @contextmanager
    def record_end(self) -> Iterator[None]:
        """A loop inside this one that reaches its limit ends this one as not converged too."""
        try:
            yield
        except PassLimitReachedError:
            self.record_not_converged()
            raise
        except RunCancelledError:
            self.report.record_step_cancelled(self.key)
            raise
        except Exception as error:
            self.report.record_step_failed(self.key, error)
            raise


def _validate_pass_limit(loop_key: str, max_passes: object) -> None:
    if isinstance(max_passes, bool) or not isinstance(max_passes, int) or max_passes < 1:
        raise InvalidPassLimitError(
            f"the loop {loop_key!r} has the pass limit {max_passes!r}, and a loop runs one pass "
            "or more"
        )


def _build_loop_output[T](
    loop: _Loop[T], ended: Finished[T] | NextPass[T], on_limit: OnLimit
) -> T | LoopResult[T]:
    if isinstance(ended, Finished):
        loop.record_converged()
        return ended.value if on_limit is OnLimit.STOP else LoopResult(ended.value, True)
    if on_limit is OnLimit.STOP:
        raise PassLimitReachedError(f"the loop {loop.key!r} reached its pass limit")
    loop.record_not_converged()
    return LoopResult(ended.value, False)
