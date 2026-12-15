"""The one place that turns what the server saw into a usage event.

``RefusalServer.call_tool`` records a tool call here, and ``UsageMiddleware`` records the
``initialize`` that starts a session. The recorder drops a tool name the registry does not
hold.
"""

from __future__ import annotations

import logging
import time
from collections.abc import Iterable, Mapping
from dataclasses import dataclass
from typing import Any

from fastapi import Request
from mcp.server.context import CallNext, HandlerResult, ServerRequestContext
from mcp.server.mcpserver import Context
from mcp.types import CallToolResult, TextContent
from pydantic import BaseModel

from tz_ps_http.mcp.usage_events import (
    ErrorKind,
    McpClient,
    SessionStarted,
    UsageEventName,
    build_error_kind,
    build_metadata,
    build_size_bucket,
    build_tool_called_model,
    calculate_milliseconds,
    normalise_client,
)
from tz_ps_http.mcp.usage_sender import UsageSender

logger = logging.getLogger(__name__)

INITIALIZE_METHOD = "initialize"


@dataclass(frozen=True)
class ToolCall:
    """What one finished tool call tells the recorder. ``seconds`` is how long the call
    took, and ``size_bytes`` the length of the text the client reads."""

    name: str
    client: McpClient
    error_kind: ErrorKind
    seconds: float
    size_bytes: int


class ToolCallRecord:
    """One call being timed. A record is written once, from whichever branch the call
    takes. Nothing here may change what the call answers, so every fault is caught and
    logged, and a call with no recorder does no work at all."""

    def __init__(
        self,
        recorder: UsageRecorder | None,
        name: str,
        context: Context[Any, Any] | None,
    ) -> None:
        self._recorder = recorder
        self._name = name
        self._context = context
        self._started = time.monotonic()

    def record_result(self, result: CallToolResult) -> None:
        if self._recorder is None:
            return
        self._record(build_result_kind(result), calculate_result_bytes(result))

    def record_failure(self, failure: BaseException) -> None:
        if self._recorder is None:
            return
        self._record(build_error_kind(failure), 0)

    def _record(self, error_kind: ErrorKind, size_bytes: int) -> None:
        try:
            self._get_recorder().record_tool_call(
                ToolCall(
                    name=self._name,
                    client=build_client(self._context),
                    error_kind=error_kind,
                    seconds=time.monotonic() - self._started,
                    size_bytes=size_bytes,
                )
            )
        except Exception:
            logger.exception("the usage event of the tool %s was not recorded", self._name)

    def _get_recorder(self) -> UsageRecorder:
        if self._recorder is None:
            raise AssertionError("a record with no recorder writes nothing")
        return self._recorder


class UsageRecorder:
    """``tool_names`` is every registered tool. A call of any other name sends nothing,
    because until the registry confirms it the name is the caller's own string."""

    def __init__(self, sender: UsageSender, tool_names: Iterable[str]) -> None:
        self._sender = sender
        self._tool_names = frozenset(tool_names)
        self._tool_called = build_tool_called_model(self._tool_names)

    def record_session_start(self, client_name: str | None) -> None:
        """Called from the middleware, whose own failure would refuse the handshake."""
        self._submit(
            UsageEventName.SESSION_STARTED, SessionStarted(client=normalise_client(client_name))
        )

    def record_tool_call(self, call: ToolCall) -> None:
        if call.name not in self._tool_names:
            return
        self._submit(
            UsageEventName.TOOL_CALLED,
            self._tool_called(
                tool=call.name,
                client=call.client,
                succeeded=call.error_kind is ErrorKind.NONE,
                error_kind=call.error_kind,
                milliseconds=calculate_milliseconds(call.seconds),
                size=build_size_bucket(call.size_bytes),
            ),
        )

    def _submit(self, event_name: UsageEventName, event: BaseModel) -> None:
        """A sender that refuses an event must not fail the call it describes."""
        try:
            self._sender.submit(event_name.value, build_metadata(event))
        except Exception:
            logger.exception("the usage event %s was not queued", event_name.value)


class UsageMiddleware:
    """``initialize`` never reaches ``call_tool``, so the session event is recorded here.
    The SDK hands every inbound request through this chain before it validates the params,
    so the client's info is the raw mapping the client sent."""

    def __init__(self, recorder: UsageRecorder) -> None:
        self._recorder = recorder

    async def __call__(
        self, ctx: ServerRequestContext[Any, Any], call_next: CallNext
    ) -> HandlerResult:
        result = await call_next(ctx)
        if ctx.method == INITIALIZE_METHOD:
            try:
                self._recorder.record_session_start(find_client_name_in_params(ctx.params))
            except Exception:
                logger.exception("the usage event of a session start was not recorded")
        return result


def find_client_name_in_params(params: Mapping[str, Any] | None) -> str | None:
    client_info = (params or {}).get("clientInfo")
    if not isinstance(client_info, Mapping):
        return None
    name = client_info.get("name")
    return name if isinstance(name, str) else None


def build_client(context: Context[Any, Any] | None) -> McpClient:
    """The stateless HTTP transport builds a connection with no client info for every
    request but ``initialize``, so the ``User-Agent`` is what names the client there."""
    if context is None:
        return McpClient.OTHER
    return normalise_client(_find_declared_client_name(context) or _find_user_agent(context))


def build_result_kind(result: CallToolResult) -> ErrorKind:
    """A tool that answers a refusal rather than raising one carries no class to read."""
    return ErrorKind.REFUSED if result.is_error else ErrorKind.NONE


def calculate_result_bytes(result: CallToolResult) -> int:
    """The text blocks alone: that is the text a client reads, and what the response cap
    measures. A lone surrogate is replaced rather than refused, because a bucket must not
    cost a call its answer."""
    content = result.content or ()
    return sum(
        len(block.text.encode(errors="replace"))
        for block in content
        if isinstance(block, TextContent)
    )


def _find_declared_client_name(context: Context[Any, Any]) -> str | None:
    try:
        params = context.session.client_params
    except (AttributeError, ValueError):
        return None
    return None if params is None else params.client_info.name


def _find_user_agent(context: Context[Any, Any]) -> str | None:
    try:
        request = context.request_context.request
    except ValueError:
        return None
    return request.headers.get("user-agent") if isinstance(request, Request) else None
