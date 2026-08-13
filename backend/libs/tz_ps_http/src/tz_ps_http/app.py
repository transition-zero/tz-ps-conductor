from __future__ import annotations

import asyncio
from collections.abc import AsyncIterator, Callable
from contextlib import asynccontextmanager
from dataclasses import dataclass, field
from typing import Protocol, cast

from fastapi import FastAPI, Request
from fastapi.responses import JSONResponse
from starlette.types import ExceptionHandler
from tz_ps_datawarehouse import IdempotencyConflictError, UnknownJobError
from tz_ps_runner import JobNotFinishedError

from tz_ps_composer import (
    DuplicateComponentError,
    InvalidComponentAttributesError,
    ProjectMismatchError,
    UnknownComponentError,
    UnknownNetworkError,
    UnknownProjectError,
    UnknownVersionError,
    get_runner,
    get_warehouse,
    stop_runner,
)
from tz_ps_http.routes import router

PROBLEM_JSON = "application/problem+json"


def _detail_of(exc: Exception) -> str:
    # The warehouse errors subclass KeyError, whose __str__ is repr(args[0]); str(exc)
    # would quote and escape the message a second time on the wire.
    if isinstance(exc, KeyError) and exc.args:
        return str(exc.args[0])
    return str(exc)


class _CarriesJobId(Protocol):
    """The shape of the two errors that know which run they are about.

    An exception handler is only ever handed a plain ``Exception``, so the two functions
    below cannot read ``job_id`` off it without help. Both ``UnknownJobError`` and
    ``JobNotFinishedError`` set ``job_id`` in their ``__init__`` and are the only errors
    routed to those functions, so the cast below is always safe.
    """

    job_id: str


def _no_such_run(exc: Exception) -> str:
    return f"no run with id {cast(_CarriesJobId, exc).job_id!r}"


def _run_has_no_results(exc: Exception) -> str:
    return f"run {cast(_CarriesJobId, exc).job_id!r} has no results"


@dataclass(frozen=True)
class Problem:
    """How one kind of error is reported to the client, as an RFC 7807 problem document."""

    status: int
    title: str
    detail: Callable[[Exception], str] = field(default=_detail_of)

    def handler(self) -> ExceptionHandler:
        async def handle(request: Request, exc: Exception) -> JSONResponse:
            body = {"title": self.title, "status": self.status, "detail": self.detail(exc)}
            return JSONResponse(status_code=self.status, content=body, media_type=PROBLEM_JSON)

        return handle


_PROBLEM_BY_ERROR: dict[type[Exception], Problem] = {
    UnknownNetworkError: Problem(404, "Network not found"),
    UnknownProjectError: Problem(404, "Project not found"),
    UnknownVersionError: Problem(404, "Version not found"),
    UnknownComponentError: Problem(404, "Component not found"),
    UnknownJobError: Problem(404, "Run not found", _no_such_run),
    DuplicateComponentError: Problem(409, "Component already exists"),
    ProjectMismatchError: Problem(409, "Network belongs to another project"),
    IdempotencyConflictError: Problem(409, "Idempotency key already used"),
    JobNotFinishedError: Problem(409, "Run has no results", _run_has_no_results),
    InvalidComponentAttributesError: Problem(422, "Invalid component attributes"),
}


@asynccontextmanager
async def _build_dependencies(_app: FastAPI) -> AsyncIterator[None]:
    """Built at startup rather than on the first request: building the runner is what
    recovers jobs the previous process left mid-flight, and a storage root the git
    backend cannot open stops the process instead of failing a run already begun.

    The runner is built in a worker thread, not inline: the build calls DBOS's
    synchronous API, which raises where an event loop is running, and blocks on
    database work besides.
    """
    # First: the git backend opens its repository here, so an unusable storage
    # root stops startup before the runner recovers jobs against it. The default
    # backend touches no file until a request, so for it this only builds.
    get_warehouse()
    await asyncio.to_thread(get_runner)
    yield
    await asyncio.to_thread(stop_runner)


def create_app() -> FastAPI:
    app = FastAPI(
        title="TransitionZero Open Core API", version="0.1.0", lifespan=_build_dependencies
    )
    app.include_router(router)
    for error_type, problem in _PROBLEM_BY_ERROR.items():
        app.add_exception_handler(error_type, problem.handler())
    return app


app = create_app()
