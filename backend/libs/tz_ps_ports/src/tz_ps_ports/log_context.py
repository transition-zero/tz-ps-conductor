from __future__ import annotations

from collections.abc import Iterator
from contextlib import contextmanager
from contextvars import ContextVar, Token

_REQUEST_ID: ContextVar[str | None] = ContextVar("request_id", default=None)
_WORKFLOW_RUN_ID: ContextVar[str | None] = ContextVar("workflow_run_id", default=None)
_STEP_KEY: ContextVar[str | None] = ContextVar("step_key", default=None)
_RUN_ID: ContextVar[str | None] = ContextVar("run_id", default=None)
_JOB_ID: ContextVar[str | None] = ContextVar("job_id", default=None)


@contextmanager
def set_log_context(
    *,
    request: str | None = None,
    workflow_run: str | None = None,
    step: str | None = None,
    run: str | None = None,
    job: str | None = None,
) -> Iterator[None]:
    """Names the request, workflow run, step, run and job that every record made in the block
    is for. ``run`` is the run of a solve, and ``step`` the step key of a workflow run. An id
    left as ``None`` keeps the value it had. A thread started in the block holds none."""
    values = (
        (_REQUEST_ID, request),
        (_WORKFLOW_RUN_ID, workflow_run),
        (_STEP_KEY, step),
        (_RUN_ID, run),
        (_JOB_ID, job),
    )
    tokens: list[tuple[ContextVar[str | None], Token[str | None]]] = [
        (variable, variable.set(value)) for variable, value in values if value is not None
    ]
    try:
        yield
    finally:
        for variable, token in reversed(tokens):
            variable.reset(token)


def build_log_context() -> dict[str, str]:
    """The ids set now, under the names ``set_log_context`` takes, in that order."""
    ids = {
        "request": _REQUEST_ID.get(),
        "workflow_run": _WORKFLOW_RUN_ID.get(),
        "step": _STEP_KEY.get(),
        "run": _RUN_ID.get(),
        "job": _JOB_ID.get(),
    }
    return {name: value for name, value in ids.items() if value is not None}
