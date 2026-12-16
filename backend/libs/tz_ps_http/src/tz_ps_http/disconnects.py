from __future__ import annotations

from collections.abc import Awaitable, Callable

import anyio
from starlette.requests import Request

CLIENT_CLOSED_REQUEST = 499
"""The status a route answers once its client has gone, which only the access log reads."""


async def run_until_disconnected[T](request: Request, work: Callable[[], Awaitable[T]]) -> T | None:
    """The answer of ``work``, or None where the client disconnects first, which cancels it.
    Call it once the request's body is read, since it reads what the client sends next."""
    # The watch starts only once the work yields, after a free budget has started the read.
    if await request.is_disconnected():
        return None
    answer: T | None = None
    failure: Exception | None = None
    async with anyio.create_task_group() as watch:
        watch.start_soon(_cancel_when_disconnected, request, watch.cancel_scope)
        try:
            answer = await work()
        except Exception as error:
            # Raised outside the group, which would wrap it in an ExceptionGroup.
            failure = error
        watch.cancel_scope.cancel()
    if failure is not None:
        raise failure
    return answer


async def _cancel_when_disconnected(request: Request, scope: anyio.CancelScope) -> None:
    while (await request.receive())["type"] != "http.disconnect":
        pass
    scope.cancel()
