from __future__ import annotations

from collections.abc import Awaitable, Callable
from typing import Protocol


class StepRecorder(Protocol):
    """Runs one step of a workflow run. An implementer that keeps what a step returns
    answers a later call with the same ``step_key`` in the same run from what it kept, and
    does not call ``function`` again."""

    def run_step[**P, R](
        self, step_key: str, function: Callable[P, R], /, *args: P.args, **kwargs: P.kwargs
    ) -> R:
        """Called on a thread with no event loop running, so an implementer may block."""
        ...

    async def run_async_step[**P, R](
        self,
        step_key: str,
        function: Callable[P, Awaitable[R]],
        /,
        *args: P.args,
        **kwargs: P.kwargs,
    ) -> R:
        """Called on the event loop of the run."""
        ...


class InProcessStepRecorder:
    """Keeps nothing, so a run that stops with its process does not continue."""

    def run_step[**P, R](
        self, step_key: str, function: Callable[P, R], /, *args: P.args, **kwargs: P.kwargs
    ) -> R:
        return function(*args, **kwargs)

    async def run_async_step[**P, R](
        self,
        step_key: str,
        function: Callable[P, Awaitable[R]],
        /,
        *args: P.args,
        **kwargs: P.kwargs,
    ) -> R:
        return await function(*args, **kwargs)
