from __future__ import annotations

import inspect
from collections.abc import Callable, Mapping
from dataclasses import dataclass
from typing import cast

from tz_ps_workflow._engine import PassLimitReachedError, get_active_outputs, run_module_function
from tz_ps_workflow._loop_pass import LoopPass
from tz_ps_workflow._loop_rows import LoopRows, build_loop_rows
from tz_ps_workflow._loops import Finished, LoopResult, NextPass, OnLimit
from tz_ps_workflow._names import CURRENT_PASS_NAME
from tz_ps_workflow._step_outputs import StepOutputs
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
    """The loop has a row of its own in the run's statuses, and so does each pass, with no
    item. A pass function that takes ``current_pass`` gets the ``LoopPass`` that it runs. A loop
    or a pass before the start of a run from a step reuses the output that an earlier run
    recorded, and the pass after a reused pass runs."""
    loop: _Loop[T] = _build_loop(pass_function, id, variables)
    if loop.rows.is_reused():
        return cast(T | LoopResult[T], loop.rows.run_reused_loop())
    loop.rows.record_started()
    with loop.rows.record_end():
        _validate_pass_limit(loop.rows.key, max_passes)
        loop.rows.validate_pass_count(max_passes)
        ended = loop.run_passes(start, max_passes)
        output = _build_loop_output(loop, ended, on_limit)
        loop.record_ended(ended, output)
        return output


def _build_loop[T](
    pass_function: Callable[..., Finished[T] | NextPass[T]],
    loop_id: str,
    variables: Mapping[str, object],
) -> _Loop[T]:
    rows = build_loop_rows(loop_id)
    context = _PassContext(rows.key, get_active_outputs(f"the loop {loop_id!r}"))
    return _Loop(rows, _build_pass_call(pass_function, context, variables))


@dataclass(frozen=True)
class _PassContext:
    loop_key: str
    outputs: StepOutputs


def _build_pass_call[T](
    pass_function: Callable[..., Finished[T] | NextPass[T]],
    context: _PassContext,
    variables: Mapping[str, object],
) -> Callable[[T, int], Finished[T] | NextPass[T]]:
    if CURRENT_PASS_NAME not in inspect.signature(pass_function).parameters:
        return lambda value, _: run_module_function(pass_function, value, **variables)

    def run_numbered_pass(value: T, number: int) -> Finished[T] | NextPass[T]:
        current_pass = LoopPass(context.loop_key, number, context.outputs)
        keywords = {CURRENT_PASS_NAME: current_pass, **variables}
        return run_module_function(pass_function, value, **keywords)

    return run_numbered_pass


@dataclass(frozen=True)
class _Loop[T]:
    rows: LoopRows
    call_pass: Callable[[T, int], Finished[T] | NextPass[T]]

    def run_passes(self, start: T, max_passes: int) -> Finished[T] | NextPass[T]:
        """The ``Finished`` of the pass that stopped, or the last pass's ``NextPass``."""
        answer: Finished[T] | NextPass[T] = NextPass(start)
        for pass_number in range(1, max_passes + 1):
            if self.rows.is_pass_reused(pass_number):
                answer = NextPass(cast(T, self.rows.run_reused_pass(pass_number, None)))
                continue
            with self.rows.record_pass(pass_number, None):
                answer = self.call_pass(answer.value, pass_number)
                self.rows.record_pass_output(pass_number, answer.value)
            if isinstance(answer, Finished):
                return answer
        return answer

    def record_ended(self, ended: Finished[T] | NextPass[T], output: T | LoopResult[T]) -> None:
        self.rows.record_loop_output(output)
        if isinstance(ended, Finished):
            self.rows.record_succeeded()
        else:
            self.rows.record_not_converged()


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
        return ended.value if on_limit is OnLimit.STOP else LoopResult(ended.value, True)
    if on_limit is OnLimit.STOP:
        raise PassLimitReachedError(f"the loop {loop.rows.key!r} reached its pass limit")
    return LoopResult(ended.value, False)
