from __future__ import annotations

from collections.abc import Awaitable, Callable

from dbos import DBOS, StepOptions
from dbos import error as dbos_error
from tz_ps_ports import StepNotRecordedError


class DbosStepRecorder:
    """Records each step under its step key, so a replay that meets another step at a recorded
    place raises rather than answering the wrong record."""

    def run_step[**P, R](
        self, step_key: str, function: Callable[P, R], /, *args: P.args, **kwargs: P.kwargs
    ) -> R:
        attempt = _StepAttempt()

        def run_function() -> R:
            return attempt.run(lambda: function(*args, **kwargs))

        try:
            return DBOS.run_step(StepOptions(name=step_key), run_function)
        except Exception as error:
            if attempt.is_unrecorded(error):
                raise StepNotRecordedError(step_key) from error
            raise

    async def run_async_step[**P, R](
        self,
        step_key: str,
        function: Callable[P, Awaitable[R]],
        /,
        *args: P.args,
        **kwargs: P.kwargs,
    ) -> R:
        attempt = _StepAttempt()

        async def run_function() -> R:
            return await attempt.run_async(lambda: function(*args, **kwargs))

        try:
            recorded: R = await DBOS.run_step_async(StepOptions(name=step_key), run_function)
        except Exception as error:
            if attempt.is_unrecorded(error):
                raise StepNotRecordedError(step_key) from error
            raise
        return recorded


class _StepAttempt:
    """What the step did in this call, so the recorder tells an error of DBOS apart from the
    step's own error."""

    def __init__(self) -> None:
        self.has_run = False
        self.error: Exception | None = None

    def run[R](self, function: Callable[[], R]) -> R:
        self.has_run = True
        try:
            return function()
        except Exception as error:
            self.error = error
            raise

    async def run_async[R](self, function: Callable[[], Awaitable[R]]) -> R:
        self.has_run = True
        try:
            return await function()
        except Exception as error:
            self.error = error
            raise

    def is_unrecorded(self, error: Exception) -> bool:
        if self.has_run:
            return error is not self.error
        # DBOS gives a code to each error about the step, such as a replay that meets another step.
        return isinstance(error, dbos_error.DBOSException) and error.dbos_error_code is None
