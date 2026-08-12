from __future__ import annotations

import uuid

from fastapi import Request
from starlette.types import ASGIApp, Receive, Scope, Send

CORRELATION_ID = "correlation_id"


class CorrelationIdMiddleware:
    """Stamps one id on each request, so a problem document's ``instance``, the log line
    for the same failure, and any version the request saves all quote the same value."""

    def __init__(self, app: ASGIApp) -> None:
        self._app = app

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] == "http":
            scope.setdefault("state", {})[CORRELATION_ID] = str(uuid.uuid4())
        await self._app(scope, receive, send)


def correlation_id_of(request: Request) -> str:
    """The request's id, minting one if the middleware did not run."""
    return str(getattr(request.state, CORRELATION_ID, None) or uuid.uuid4())
