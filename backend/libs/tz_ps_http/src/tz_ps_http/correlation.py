from __future__ import annotations

import uuid

from fastapi import Request
from starlette.types import ASGIApp, Receive, Scope, Send
from tz_ps_ports import set_log_context

CORRELATION_ID = "correlation_id"


class CorrelationIdMiddleware:
    """Stamps one id on each request, so a problem document's ``instance``, each log
    record the request makes, and any version the request saves all quote the same
    value."""

    def __init__(self, app: ASGIApp) -> None:
        self._app = app

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] != "http":
            await self._app(scope, receive, send)
            return
        correlation_id = str(uuid.uuid4())
        scope.setdefault("state", {})[CORRELATION_ID] = correlation_id
        with set_log_context(request=correlation_id):
            await self._app(scope, receive, send)


def get_correlation_id(request: Request) -> str:
    """The request's id.

    Raises LookupError when the middleware did not run: minting one here instead would
    put a different id on the wire from the one in the log, which is what the id exists
    to make impossible.
    """
    correlation_id = getattr(request.state, CORRELATION_ID, None)
    if not isinstance(correlation_id, str):
        raise LookupError("CorrelationIdMiddleware did not run for this request")
    return correlation_id


def build_request_note(request: Request) -> str:
    """Ties a saved version back to the log line for the request that wrote it."""
    return f"request urn:uuid:{get_correlation_id(request)}"
