from __future__ import annotations

from fastapi import FastAPI, Request
from fastapi.responses import JSONResponse
from tz_ps_ports import IdempotencyConflictError, UnknownJobError
from tz_ps_runner import JobNotFinishedError

from tz_ps_composer import (
    DuplicateComponentError,
    InvalidComponentAttributesError,
    ProjectMismatchError,
    UnknownComponentError,
    UnknownNetworkError,
    UnknownProjectError,
    UnknownVersionError,
)
from tz_ps_http.routes import router

PROBLEM_JSON = "application/problem+json"

_PROBLEM_BY_ERROR: dict[type[Exception], tuple[int, str]] = {
    UnknownNetworkError: (404, "Network not found"),
    UnknownProjectError: (404, "Project not found"),
    UnknownVersionError: (404, "Version not found"),
    UnknownComponentError: (404, "Component not found"),
    DuplicateComponentError: (409, "Component already exists"),
    ProjectMismatchError: (409, "Network belongs to another project"),
    IdempotencyConflictError: (409, "Idempotency key already used"),
    InvalidComponentAttributesError: (422, "Invalid component attributes"),
}


def create_app() -> FastAPI:
    app = FastAPI(title="TransitionZero Open Core API", version="0.1.0")
    app.include_router(router)
    app.add_exception_handler(UnknownJobError, _unknown_run_handler)
    app.add_exception_handler(JobNotFinishedError, _run_not_finished_handler)
    for error_type in _PROBLEM_BY_ERROR:
        app.add_exception_handler(error_type, _composer_error_handler)
    return app


def _problem_in_rfc_7807_standard(status_code: int, title: str, detail: str) -> JSONResponse:
    body = {"title": title, "status": status_code, "detail": detail}
    return JSONResponse(status_code=status_code, content=body, media_type=PROBLEM_JSON)


async def _unknown_run_handler(request: Request, exc: Exception) -> JSONResponse:
    run_id = getattr(exc, "job_id", None)
    detail = f"no run with id {run_id!r}" if run_id is not None else _detail_of(exc)
    return _problem_in_rfc_7807_standard(404, "Run not found", detail)


async def _run_not_finished_handler(request: Request, exc: Exception) -> JSONResponse:
    run_id = getattr(exc, "job_id", None)
    detail = f"run {run_id!r} has no results" if run_id is not None else _detail_of(exc)
    return _problem_in_rfc_7807_standard(409, "Run has no results", detail)


async def _composer_error_handler(request: Request, exc: Exception) -> JSONResponse:
    status_code, title = _problem_for(exc)
    return _problem_in_rfc_7807_standard(status_code, title, _detail_of(exc))


def _problem_for(exc: Exception) -> tuple[int, str]:
    """Matched by isinstance, so a subclass of a mapped error still resolves."""
    for error_type, problem in _PROBLEM_BY_ERROR.items():
        if isinstance(exc, error_type):
            return problem
    return (500, "Unexpected error")


def _detail_of(exc: Exception) -> str:
    # The warehouse errors subclass KeyError, whose __str__ is repr(args[0]); str(exc)
    # would quote and escape the message a second time on the wire.
    if isinstance(exc, KeyError) and exc.args:
        return str(exc.args[0])
    return str(exc)


app = create_app()
