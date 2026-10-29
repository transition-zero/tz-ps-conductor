from __future__ import annotations

from collections.abc import Awaitable, Callable

from dbos import DBOS, StepOptions


class DbosStepRecorder:
    """Records each step under its step key, so a replay that meets another step at a recorded
    place raises rather than answering the wrong record."""

    def run_step[**P, R](
        self, step_key: str, function: Callable[P, R], /, *args: P.args, **kwargs: P.kwargs
    ) -> R:
        return DBOS.run_step(StepOptions(name=step_key), function, *args, **kwargs)

    async def run_async_step[**P, R](
        self,
        step_key: str,
        function: Callable[P, Awaitable[R]],
        /,
        *args: P.args,
        **kwargs: P.kwargs,
    ) -> R:
        async def run_function() -> R:
            return await function(*args, **kwargs)

        recorded: R = await DBOS.run_step_async(StepOptions(name=step_key), run_function)
        return recorded
