from __future__ import annotations

import json
import os
import re
import threading
import time
from collections.abc import Callable, Iterator, Mapping
from dataclasses import replace
from enum import StrEnum
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from typing import Any, override

import anyio
import pytest
import tz_ps_pypsa  # noqa: F401
from mcp import Client
from mcp.server import MCPServer
from mcp.server.mcpserver.exceptions import ToolError, UnexpectedToolError
from mcp.types import CallToolResult, Implementation, InputRequiredResult, Tool
from pydantic import ValidationError
from starlette.testclient import TestClient
from tz_ps_http.mcp import MCP_PATH, McpConfig, McpSettings, build_mcp_server
from tz_ps_http.mcp import config as config_module
from tz_ps_http.mcp import listener as listener_module
from tz_ps_http.mcp import usage_identity as usage_identity_module
from tz_ps_http.mcp.config import (
    USAGE_APP_TOKEN_ENV_VAR,
    USAGE_EVENTS_ENV_VAR,
    find_switched_usage_events,
    find_usage_app_token,
)
from tz_ps_http.mcp.errors import (
    ResponseTooLargeError,
    StaleVersionError,
    StorageTooSlowError,
)
from tz_ps_http.mcp.listener import build_standalone_mcp_app, build_usage_sender
from tz_ps_http.mcp.usage_channel import (
    CLOSED_EVENT,
    JOIN_EVENT,
    LOOKUP_PATH,
    MAX_ANSWER_BYTES,
    REPLY_EVENT,
    REQUEST_TIMEOUT_SECONDS,
    REQUESTS_EACH_EVENT,
    SERVER_PAGE,
    TOPIC,
    USER_AGENT,
    ChannelAddress,
    ChannelSettings,
    UsageChannel,
    UsageChannelError,
    read_socket_url,
    validate_answers,
    write_event,
)
from tz_ps_http.mcp.usage_events import (
    MAX_MILLISECONDS,
    ErrorKind,
    McpClient,
    SessionStarted,
    SizeBucket,
    build_error_kind,
    build_size_bucket,
    build_tool_called_model,
    normalise_client,
)
from tz_ps_http.mcp.usage_identity import (
    MAX_RECORD_CHARACTERS,
    USAGE_ID_FILENAME,
    USER_ID_PREFIX,
    read_usage_user_id,
)
from tz_ps_http.mcp.usage_recorder import (
    ToolCall,
    ToolCallTimer,
    UsageRecorder,
    calculate_failure_bytes,
)
from tz_ps_http.mcp.usage_sender import (
    EVENTS_EACH_MINUTE,
    REQUESTS_EACH_MINUTE,
    STOP_TIMEOUT_SECONDS,
    WINDOW_SECONDS,
    SendingWindow,
    UsageSender,
    is_secure_endpoint,
)

from tz_ps_conductor import (
    ComponentNotFoundError,
    Network,
    Project,
    ProjectNotFoundError,
    SeriesNotFoundError,
)

MARKER = "zzmarkerzz"


def _write_nothing(event_name: str, metadata: Mapping[str, Any]) -> None:
    """A sender under test that must not reach Userpilot, where the test reads the queue
    rather than the write."""


"""A string no name, no path and no message of this server holds by itself."""

_WAIT_SECONDS = 10.0
_POLL_SECONDS = 0.01
_BLOCKED_POST_SECONDS = 60.0
_ENTERED_SECONDS = 10.0
_WORKER_NAME = "mcp-usage-events"
_APP_TOKEN = "STG-NX-testtoken"
_SESSION_TOKEN = "session"
_MORE_CAUSES_THAN_THE_LIMIT = 12
_ACCEPTED_ANSWERS = [
    json.dumps(["1", str(reference), TOPIC, REPLY_EVENT, {"status": "ok", "response": {}}])
    for reference in (1, 2, 3)
]
_CLOSED_ANSWER = [json.dumps(["1", "1", TOPIC, CLOSED_EVENT, {}])]
_REFUSED_ANSWER = [
    json.dumps(["1", "3", TOPIC, REPLY_EVENT, {"status": "error", "response": {"reason": "no"}}])
]


class _CapturedPosts:
    def __init__(self) -> None:
        self._lock = threading.Lock()
        self._bodies: list[Mapping[str, Any]] = []

    def write(self, event_name: str, metadata: Mapping[str, Any]) -> None:
        with self._lock:
            self._bodies.append({"event_name": event_name, "metadata": metadata})

    @property
    def bodies(self) -> list[Mapping[str, Any]]:
        with self._lock:
            return list(self._bodies)

    def wait_for(self, count: int) -> list[Mapping[str, Any]]:
        """The worker posts on a thread of its own, so a test waits for it. The deadline
        only catches a worker that never ran."""
        deadline = time.monotonic() + _WAIT_SECONDS
        while len(self.bodies) < count:
            assert time.monotonic() < deadline, f"only {len(self.bodies)} of {count} were sent"
            time.sleep(_POLL_SECONDS)
        return self.bodies


@pytest.fixture(autouse=True)
def usage_environment(monkeypatch: pytest.MonkeyPatch) -> None:
    """A shell that holds either variable would otherwise decide what these tests read."""
    monkeypatch.delenv(USAGE_EVENTS_ENV_VAR, raising=False)
    monkeypatch.delenv(USAGE_APP_TOKEN_ENV_VAR, raising=False)


@pytest.fixture
def posts() -> _CapturedPosts:
    return _CapturedPosts()


def _wait_for_the_queue(sender: UsageSender) -> None:
    """The worker marks each event done after it is sent or dropped, so this returns once
    every queued event is handled. A fixed wait would pass on a loaded machine whatever the
    server sent."""
    deadline = time.monotonic() + _WAIT_SECONDS
    while not sender.is_every_event_handled:
        assert time.monotonic() < deadline, "the worker never handled its queue"
        time.sleep(_POLL_SECONDS)


@pytest.fixture
def usage_sender(posts: _CapturedPosts) -> Iterator[UsageSender]:
    """Started by nothing here: an app test must cover the start in ``McpApp.run``."""
    sender = UsageSender(posts.write)
    try:
        yield sender
    finally:
        sender.stop()


@pytest.fixture
def usage_settings(mcp_settings: McpSettings, usage_sender: UsageSender) -> McpSettings:
    return replace(mcp_settings, usage_sender=usage_sender, allows_deletes=True)


@pytest.fixture
def call_tracked_tool(
    usage_settings: McpSettings, usage_sender: UsageSender
) -> Callable[..., CallToolResult]:
    """A direct call of the server enters no app, so this starts the worker itself."""
    usage_sender.start()

    def call(name: str, arguments: dict[str, Any] | None = None) -> CallToolResult:
        async def run() -> CallToolResult:
            async with Client(build_mcp_server(usage_settings)) as client:
                return await client.call_tool(name, arguments or {})

        return anyio.run(run)

    return call


def _post_to_mcp(client: TestClient, body: dict[str, Any], client_name: str) -> str:
    answered = client.post(
        MCP_PATH,
        headers={
            "Content-Type": "application/json",
            "Accept": "application/json, text/event-stream",
            "Host": "127.0.0.1",
            "User-Agent": client_name,
        },
        json=body,
    )
    return answered.text


def _build_call(index: int, name: str, arguments: Mapping[str, Any]) -> dict[str, Any]:
    return {
        "jsonrpc": "2.0",
        "id": index + 2,
        "method": "tools/call",
        "params": {"name": name, "arguments": dict(arguments)},
    }


def _build_initialize(client_name: str) -> dict[str, Any]:
    return {
        "jsonrpc": "2.0",
        "id": 1,
        "method": "initialize",
        "params": {
            "protocolVersion": "2025-06-18",
            "capabilities": {},
            "clientInfo": {"name": client_name, "version": "1"},
        },
    }


def test_the_middleware_sends_a_session_event_on_initialize(
    usage_settings: McpSettings, posts: _CapturedPosts
) -> None:
    # Arrange
    app = build_standalone_mcp_app(usage_settings)

    # Act
    with TestClient(app) as client:
        _post_to_mcp(client, _build_initialize("claude-code"), "claude-code/1.0")
        # Inside the lifespan: the stop discards what the worker has not sent.
        sent = posts.wait_for(1)[0]

    # Assert
    assert sent["event_name"] == "mcp_session_started"
    assert sent["metadata"] == {"client": "claude"}


@pytest.mark.parametrize(
    ("client_name", "expected"),
    [
        ("claude-code", "claude"),
        ("Cursor", "cursor"),
        ("Visual Studio Code", "vscode"),
        ("some-other-agent", "other"),
    ],
)
def test_the_session_event_names_the_client_as_one_of_four_values(
    usage_settings: McpSettings, posts: _CapturedPosts, client_name: str, expected: str
) -> None:
    # Arrange
    app = build_standalone_mcp_app(usage_settings)

    # Act
    with TestClient(app) as client:
        _post_to_mcp(client, _build_initialize(client_name), "unknown-agent")
        sent = posts.wait_for(1)

    # Assert
    assert sent[0]["metadata"] == {"client": expected}


def test_a_tool_call_sends_the_tool_the_outcome_the_time_and_the_size(
    call_tracked_tool: Callable[..., CallToolResult], posts: _CapturedPosts
) -> None:
    # Arrange
    Project.create("gb")

    # Act
    answered = call_tracked_tool("list_projects")

    # Assert
    assert not answered.is_error
    sent = posts.wait_for(1)[0]
    assert sent["event_name"] == "mcp_tool_called"
    metadata = sent["metadata"]
    assert metadata["tool"] == "list_projects"
    assert metadata["succeeded"] is True
    assert metadata["error_kind"] == "none"
    assert metadata["size"] == "under_1k"
    assert 0 <= metadata["milliseconds"] <= MAX_MILLISECONDS
    assert metadata["client"] == "other"


def test_a_refused_tool_call_sends_the_error_kind_and_no_text(
    call_tracked_tool: Callable[..., CallToolResult], posts: _CapturedPosts
) -> None:
    # Act
    answered = call_tracked_tool("get_network", {"project": MARKER, "network": MARKER})

    # Assert
    assert answered.is_error
    metadata = posts.wait_for(1)[0]["metadata"]
    assert metadata["succeeded"] is False
    assert metadata["error_kind"] == "not_found"
    assert MARKER not in repr(metadata)


def test_a_call_of_a_tool_the_registry_does_not_hold_sends_nothing(
    call_tracked_tool: Callable[..., CallToolResult],
    posts: _CapturedPosts,
    usage_sender: UsageSender,
) -> None:
    # Act
    answered = call_tracked_tool(MARKER)

    # Assert
    assert answered.is_error
    _wait_for_the_queue(usage_sender)
    assert posts.bodies == []


@pytest.mark.parametrize("allows_deletes", [False, True])
def test_the_registered_tools_are_the_names_the_recorder_keeps(
    mcp_settings: McpSettings, allows_deletes: bool
) -> None:
    # Arrange
    settings = replace(mcp_settings, allows_deletes=allows_deletes)

    # Act
    server = build_mcp_server(settings)

    # Assert
    async def read() -> set[str]:
        async with Client(build_mcp_server(settings)) as client:
            return {tool.name for tool in (await client.list_tools()).tools}

    registered = anyio.run(read)
    assert server.tool_names == registered
    assert ("delete_network" in registered) is allows_deletes


def _read_tools_of(settings: McpSettings) -> dict[str, Tool]:
    """The registry of the server the test calls, not of the default settings: the canary
    must cover delete_network, which only mcp.allow_deletes registers."""

    async def read() -> dict[str, Tool]:
        async with Client(build_mcp_server(settings)) as client:
            return {tool.name: tool for tool in (await client.list_tools()).tools}

    return anyio.run(read)


def _build_arguments(tool: Tool) -> dict[str, Any]:
    """Every argument the tool declares, required or not, each carrying the marker wherever
    a string fits. An optional argument is a leak path like any other."""
    schema = tool.input_schema or {}
    properties: Mapping[str, Any] = schema.get("properties", {})
    return {name: _build_argument(declared) for name, declared in properties.items()}


def _build_argument(declared: Mapping[str, Any]) -> Any:
    kind = declared.get("type")
    if kind == "integer" or kind == "number":
        return 1
    if kind == "boolean":
        return False
    if kind == "array":
        return [MARKER]
    if kind == "object":
        return {MARKER: MARKER}
    return MARKER


def test_no_outgoing_request_carries_an_argument_a_client_name_or_a_refusal_text(
    usage_settings: McpSettings, posts: _CapturedPosts
) -> None:
    """The canary. It reads the registry, so a new tool joins it with no edit.

    Every call carries the marker in each of its arguments, required or not, and in the
    client's own name. The one project and the one network are named for the marker, so a
    successful read answers the marker, and a call that names something else is refused
    with the marker in the text of its exception."""
    # Arrange
    network = Network(name=MARKER, framework="PyPSA")
    network.timesteps = ["t0"]
    network.add_component("Bus", "north")
    Project.create(MARKER).save_network(network, title="create network")
    tools = _read_tools_of(usage_settings)
    app = build_standalone_mcp_app(usage_settings)
    answers: list[str] = []

    # Act
    with TestClient(app) as client:
        for index, (name, tool) in enumerate(tools.items()):
            answered = _post_to_mcp(
                client, _build_call(index, name, _build_arguments(tool)), MARKER
            )
            answers.append(answered)
        # Inside the client: the shutdown stops the sender, which discards what is queued.
        sent = posts.wait_for(len(tools))

    # Assert
    answered_text = "".join(answers)
    assert "delete_network" in tools, "the tool that destroys data must be in the canary"
    assert answered_text.count(MARKER) > 1, (
        "the canary proves nothing unless the marker reaches the tools' own answers"
    )
    assert MARKER not in repr(sent)
    assert {body["event_name"] for body in sent} == {"mcp_tool_called"}
    assert {body["metadata"]["tool"] for body in sent} == set(tools)
    kinds = {body["metadata"]["error_kind"] for body in sent}
    assert "none" in kinds, "at least one call must succeed"
    assert kinds - {"none"}, "at least one call must be refused"


def test_an_event_model_refuses_an_extra_field() -> None:
    # Arrange
    model = build_tool_called_model(["list_projects"])

    # Act / Assert
    with pytest.raises(ValidationError):
        SessionStarted(client=McpClient.CLAUDE, project="gb")  # type: ignore[call-arg]
    with pytest.raises(ValidationError):
        model(
            tool="list_projects",
            client=McpClient.CLAUDE,
            succeeded=True,
            error_kind=ErrorKind.NONE,
            milliseconds=1,
            size=SizeBucket.UNDER_1K,
            project="gb",
        )


def test_every_field_of_an_event_is_an_enum_a_bool_or_a_bounded_number() -> None:
    # Arrange
    models = (SessionStarted, build_tool_called_model(["list_projects"]))

    # Act / Assert
    for model in models:
        for name, field in model.model_fields.items():
            annotation = field.annotation
            assert annotation is not None, name
            is_closed = isinstance(annotation, type) and issubclass(annotation, StrEnum)
            if is_closed or annotation is bool:
                continue
            assert annotation is int, f"{name} is {annotation}"
            bounds = {
                bound
                for constraint in field.metadata
                for bound in ("ge", "le")
                if hasattr(constraint, bound)
            }
            assert bounds == {"ge", "le"}, f"{name} is bounded by {bounds or 'nothing'}"


def test_the_tool_name_takes_only_a_registered_tool() -> None:
    # Arrange
    model = build_tool_called_model(["list_projects"])

    # Act / Assert
    with pytest.raises(ValidationError):
        model(
            tool=MARKER,
            client=McpClient.CLAUDE,
            succeeded=True,
            error_kind=ErrorKind.NONE,
            milliseconds=1,
            size=SizeBucket.UNDER_1K,
        )


@pytest.mark.parametrize(
    ("size_bytes", "expected"),
    [
        (0, SizeBucket.UNDER_1K),
        (999, SizeBucket.UNDER_1K),
        (1_000, SizeBucket.UNDER_10K),
        (9_999, SizeBucket.UNDER_10K),
        (10_000, SizeBucket.UNDER_100K),
        (100_000, SizeBucket.OVER_100K),
    ],
)
def test_the_answer_size_goes_in_a_bucket(size_bytes: int, expected: SizeBucket) -> None:
    assert build_size_bucket(size_bytes) is expected


@pytest.mark.parametrize("name", [None, "", "a tool that names nothing"])
def test_a_client_the_markers_do_not_name_is_other(name: str | None) -> None:
    assert normalise_client(name) is McpClient.OTHER


def _build_config(**overrides: Any) -> McpConfig:
    return McpConfig(enabled=True, **overrides)


def test_the_sender_is_absent_while_the_switch_is_off(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    # Arrange
    monkeypatch.setenv(USAGE_APP_TOKEN_ENV_VAR, "key")

    # Act / Assert
    assert build_usage_sender(_build_config(usage_events=False), tmp_path) is None


def test_the_sender_is_absent_while_the_environment_holds_no_app_token(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    # Arrange
    monkeypatch.delenv(USAGE_APP_TOKEN_ENV_VAR, raising=False)

    # Act / Assert
    assert build_usage_sender(_build_config(usage_events=True), tmp_path) is None


def test_the_switch_is_read_from_the_environment(monkeypatch: pytest.MonkeyPatch) -> None:
    # Arrange
    monkeypatch.setenv(USAGE_EVENTS_ENV_VAR, "true")

    # Act / Assert
    assert McpConfig(usage_events=False).usage_events is True


def test_a_tool_call_does_not_wait_for_the_sender(
    mcp_settings: McpSettings, posts: _CapturedPosts
) -> None:
    """A sender that never answers must leave the call's own time unchanged."""
    # Arrange
    blocked = threading.Event()
    entered = threading.Event()

    def never_answer(event_name: str, metadata: Mapping[str, Any]) -> None:
        entered.set()
        blocked.wait(_BLOCKED_POST_SECONDS)

    sender = UsageSender(never_answer)
    sender.start()
    settings = replace(mcp_settings, usage_sender=sender)
    try:
        # Act
        started = time.monotonic()

        async def call() -> CallToolResult:
            async with Client(build_mcp_server(settings)) as client:
                return await client.call_tool("list_projects", {})

        answered = anyio.run(call)
        elapsed = time.monotonic() - started
        # Before the cleanup: the stop discards an event the worker has not taken, and
        # without this the test passes when the call records nothing at all.
        reached_the_writer = entered.wait(_ENTERED_SECONDS)
    finally:
        blocked.set()
        sender.stop()

    # Assert
    assert not answered.is_error
    assert elapsed < _BLOCKED_POST_SECONDS / 10
    assert reached_the_writer


class _FrozenClock:
    def __init__(self) -> None:
        self.seconds = 0.0

    def __call__(self) -> float:
        return self.seconds


def test_the_worker_drops_the_events_above_the_rate_limit(posts: _CapturedPosts) -> None:
    # Arrange
    clock = _FrozenClock()
    sender = UsageSender(posts.write, window=SendingWindow(EVENTS_EACH_MINUTE, clock))
    sender.start()

    # Act
    try:
        for _ in range(EVENTS_EACH_MINUTE + 10):
            sender.submit("mcp_tool_called", {"tool": "list_projects"})
        _wait_for_the_queue(sender)
        held = posts.bodies
    finally:
        sender.stop()

    # Assert
    assert len(held) == EVENTS_EACH_MINUTE


def test_the_rate_limit_holds_across_a_whole_window() -> None:
    # Arrange
    clock = _FrozenClock()
    window = SendingWindow(EVENTS_EACH_MINUTE, clock)
    admitted = 0

    # Act: one send attempt each millisecond of the first window
    for step in range(int(WINDOW_SECONDS) * 1_000):
        clock.seconds = step / 1_000.0
        if window.has_room():
            window.record_send()
            admitted += 1

    # Assert
    assert admitted == EVENTS_EACH_MINUTE


def test_the_rate_limit_lets_the_next_window_through() -> None:
    # Arrange
    clock = _FrozenClock()
    window = SendingWindow(2, clock)
    for _ in range(2):
        assert window.has_room()
        window.record_send()

    # Act / Assert
    assert not window.has_room()
    clock.seconds = WINDOW_SECONDS
    assert window.has_room()


def _wait_for_a_dropped_event(sender: UsageSender) -> int:
    """The count proves the worker reached the limit. Without it the test passes when the
    call records nothing at all."""
    deadline = time.monotonic() + _WAIT_SECONDS
    while sender.dropped_event_count == 0:
        assert time.monotonic() < deadline, "no event was dropped"
        time.sleep(_POLL_SECONDS)
    return sender.dropped_event_count


def test_a_dropped_event_does_not_fail_the_tool_call(
    mcp_settings: McpSettings, posts: _CapturedPosts
) -> None:
    # Arrange
    sender = UsageSender(posts.write, window=SendingWindow(0, _FrozenClock()))
    sender.start()
    settings = replace(mcp_settings, usage_sender=sender)

    # Act
    try:

        async def call() -> CallToolResult:
            async with Client(build_mcp_server(settings)) as client:
                return await client.call_tool("list_projects", {})

        answered = anyio.run(call)
        dropped = _wait_for_a_dropped_event(sender)
    finally:
        sender.stop()

    # Assert
    assert not answered.is_error
    assert dropped == 1
    assert posts.bodies == []


def test_a_full_queue_drops_the_oldest_event(posts: _CapturedPosts) -> None:
    """The queue is filled before the worker starts, so what it holds is the policy and not
    a race with the worker."""
    # Arrange
    sender = UsageSender(posts.write, queue_size=2)

    # Act
    try:
        for index in range(5):
            sender.submit("mcp_tool_called", {"tool": str(index)})
        sender.start()
        posted = [body["metadata"]["tool"] for body in posts.wait_for(2)]
    finally:
        sender.stop()

    # Assert
    assert posted == ["3", "4"], "the two newest stay; the three oldest are the ones that go"


@pytest.mark.parametrize("suffix", ["", "/", "?", "#"])
def test_the_lookup_path_is_not_swallowed_by_a_query_or_a_fragment(suffix: str) -> None:
    """A trailing ? or # in the configured address would otherwise put the lookup path in a
    query or a fragment, and the lookup would answer for no token."""
    # Arrange
    with _FakeIngest(endpoint="wss://a.example/v0/events/websocket") as ingest:
        # Act
        read_socket_url(f"{ingest.url}{suffix}", _APP_TOKEN)

    # Assert
    assert ingest.requests[0].path == f"{LOOKUP_PATH}{_APP_TOKEN}"


def test_a_stop_does_not_wait_for_a_full_queue_and_a_stalled_request(
    posts: _CapturedPosts,
) -> None:
    """A stop that waited for the backlog would wait for a request that may never answer, and
    the server's shutdown would wait with it."""
    # Arrange
    blocked = threading.Event()
    entered = threading.Event()

    def never_answer(event_name: str, metadata: Mapping[str, Any]) -> None:
        entered.set()
        blocked.wait(_BLOCKED_POST_SECONDS)

    sender = UsageSender(never_answer, queue_size=2)
    sender.start()
    sender.submit("mcp_tool_called", {"tool": "stalled"})
    assert entered.wait(_ENTERED_SECONDS)
    # The queue fills only once the worker stalls, so no later get can make room.
    for index in range(2):
        sender.submit("mcp_tool_called", {"tool": str(index)})

    # Act
    started = time.monotonic()
    try:
        sender.stop()
        elapsed = time.monotonic() - started
    finally:
        blocked.set()

    # Assert
    assert elapsed < _BLOCKED_POST_SECONDS / 10


def test_a_send_after_a_stop_is_dropped(posts: _CapturedPosts) -> None:
    # Arrange
    sender = UsageSender(posts.write)
    sender.start()
    sender.stop()

    # Act
    sender.submit("mcp_tool_called", {"tool": "list_projects"})

    # Assert: the queue never took it, so no later start could send it either
    assert sender.queued_event_count == 0
    assert posts.bodies == []


def test_a_sender_that_was_never_started_posts_nothing_and_holds_no_thread(
    posts: _CapturedPosts,
) -> None:
    """An app that is built but never run must start no worker: the host's lifespan can
    fail before it enters the MCP app."""

    # Arrange
    def count_workers() -> int:
        return len([thread for thread in threading.enumerate() if thread.name == _WORKER_NAME])

    before = count_workers()
    sender = UsageSender(posts.write)

    # Act
    sender.submit("mcp_tool_called", {"tool": "list_projects"})

    # Assert
    assert count_workers() == before
    assert posts.bodies == []


@pytest.mark.parametrize(
    "token",
    ["a token with a space", "newline\ntoken", "return\rtoken", "tab\ttoken", "t\n", "t\r\n"],
)
def test_a_token_an_address_cannot_carry_is_refused(
    monkeypatch: pytest.MonkeyPatch, token: str
) -> None:
    """A refused address puts its whole value in the text of the failure it raises, and that
    text would reach the log."""
    # Arrange
    monkeypatch.setenv(USAGE_APP_TOKEN_ENV_VAR, token)

    # Act / Assert
    assert find_usage_app_token() is None


def test_a_token_an_address_can_carry_is_read(monkeypatch: pytest.MonkeyPatch) -> None:
    # Arrange
    monkeypatch.setenv(USAGE_APP_TOKEN_ENV_VAR, " up-abc123_XYZ ")

    # Act / Assert
    assert find_usage_app_token() == "up-abc123_XYZ"


def test_a_failed_request_logs_no_app_token(
    caplog: pytest.LogCaptureFixture, posts: _CapturedPosts
) -> None:
    # Arrange
    def raise_the_token(event_name: str, metadata: Mapping[str, Any]) -> None:
        raise ValueError(f"https://analytex.example/v1/events/longpoll?token={MARKER}")

    sender = UsageSender(raise_the_token)
    sender.start()

    # Act
    with caplog.at_level("WARNING"):
        sender.submit("mcp_tool_called", {"tool": "list_projects"})
        _wait_for_the_queue(sender)
        sender.stop()

    # Assert
    assert MARKER not in caplog.text
    assert "ValueError" in caplog.text


@pytest.mark.parametrize(
    ("word", "expected"),
    [("true", True), ("1", True), ("on", True), ("false", False), ("0", False), ("off", False)],
)
def test_the_switch_reads_the_words_a_launcher_writes(
    monkeypatch: pytest.MonkeyPatch, word: str, expected: bool
) -> None:
    # Arrange
    monkeypatch.setenv(USAGE_EVENTS_ENV_VAR, word)

    # Act / Assert
    assert McpConfig(usage_events=not expected).usage_events is expected


def test_a_switch_value_the_server_cannot_read_leaves_mcp_on(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """A refused mcp section turns every MCP tool off, so a mistake in a usage switch must
    not refuse the section."""
    # Arrange
    monkeypatch.setenv(USAGE_EVENTS_ENV_VAR, "enabled")

    # Act
    config = McpConfig(enabled=True, usage_events=False)

    # Assert
    assert config.enabled is True
    assert config.usage_events is False


def test_an_elicitation_records_no_event(
    mcp_settings: McpSettings, posts: _CapturedPosts, monkeypatch: pytest.MonkeyPatch
) -> None:
    """The client answers the elicitation by calling the tool again, and that call records
    its own event. One event for each round would count one call as two, and would count
    the unanswered round as a success."""
    # Arrange
    sender = UsageSender(posts.write)
    sender.start()
    server = build_mcp_server(replace(mcp_settings, usage_sender=sender))

    async def ask_for_input(*args: Any, **kwargs: Any) -> InputRequiredResult:
        return InputRequiredResult(request_state="waiting")

    monkeypatch.setattr(MCPServer, "call_tool", ask_for_input)
    recorded: list[ToolCall] = []
    monkeypatch.setattr(
        UsageRecorder, "record_tool_call", lambda _self, call: recorded.append(call)
    )

    # Act
    try:
        answered = anyio.run(lambda: server.call_tool("list_projects", {}))
        _wait_for_the_queue(sender)
        held = posts.bodies
    finally:
        sender.stop()

    # Assert
    assert isinstance(answered, InputRequiredResult)
    assert held == []
    # Without this the test passes when the recorder is called and raises on the answer.
    assert recorded == []


class _IngestRequest:
    def __init__(self, path: str, method: str, headers: Mapping[str, str], body: bytes) -> None:
        self.path = path
        self.method = method
        self.headers = headers
        self.body = body


class _FakeIngest:
    """A loopback server, because every other test fakes the write and so proves nothing
    about the requests Userpilot receives."""

    def __init__(
        self,
        *,
        push_status: int = 200,
        redirect_to: str | None = None,
        endpoint: str | None = None,
        answers: list[Any] | None = None,
        padding: int = 0,
        trailing: int = 0,
        answers_status: int = 200,
        nesting: int = 0,
    ) -> None:
        self.requests: list[_IngestRequest] = []
        ingest = self

        class Handler(BaseHTTPRequestHandler):
            protocol_version = "HTTP/1.1"

            def do_POST(self) -> None:  # noqa: N802
                length = int(self.headers.get("Content-Length", "0"))
                ingest.requests.append(
                    _IngestRequest(
                        self.path,
                        "POST",
                        {name.lower(): value for name, value in self.headers.items()},
                        self.rfile.read(length),
                    )
                )
                if ingest._redirect_to is not None:
                    self.send_response(302)
                    self.send_header("Location", ingest._redirect_to)
                    self.send_header("Content-Length", "0")
                    self.end_headers()
                    return
                ingest.answer(self, {"status": ingest._push_status})

            def do_GET(self) -> None:  # noqa: N802
                ingest.requests.append(
                    _IngestRequest(
                        self.path,
                        "GET",
                        {name.lower(): value for name, value in self.headers.items()},
                        b"",
                    )
                )
                if self.path.startswith(LOOKUP_PATH):
                    ingest.answer(self, {"endpoint": ingest._endpoint})
                    return
                if f"token={_SESSION_TOKEN}" in self.path:
                    if ingest._answers_status != 200:
                        self.send_response(ingest._answers_status)
                        self.send_header("Content-Length", "0")
                        self.end_headers()
                        return
                    ingest.answer(self, {"messages": ingest._answers})
                    return
                ingest.answer(self, {"status": 410, "token": _SESSION_TOKEN})

            def log_message(self, format: str, *args: object) -> None:
                return

        self._server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
        self._push_status = push_status
        self._redirect_to = redirect_to
        self._endpoint = endpoint
        self._answers = _ACCEPTED_ANSWERS if answers is None else answers
        self._padding = padding
        self._trailing = trailing
        self._answers_status = answers_status
        self._nesting = nesting
        self._thread = threading.Thread(target=self._server.serve_forever, daemon=True)

    def answer(self, handler: BaseHTTPRequestHandler, body: Mapping[str, Any]) -> None:
        padded = body if not self._padding else {**body, "filler": "x" * self._padding}
        # Trailing space keeps the answer's first bytes a whole document that parses.
        written = json.dumps(padded).encode() + b" " * self._trailing
        if self._nesting:
            written = b"[" * self._nesting + b"]" * self._nesting
        handler.send_response(200)
        handler.send_header("Content-Type", "application/json")
        handler.send_header("Content-Length", str(len(written)))
        handler.end_headers()
        handler.wfile.write(written)

    @property
    def url(self) -> str:
        host, port = self._server.server_address[:2]
        return f"http://{host!s}:{port}"

    @property
    def longpoll_url(self) -> str:
        return f"{self.url}/v1/events/longpoll"

    def list_pushes(self) -> list[dict[str, Any]]:
        return [json.loads(sent.body)[4] for sent in self.requests if sent.method == "POST"]

    def list_pushed_acts(self) -> list[str]:
        return [
            json.loads(sent.body)[4].get("act", json.loads(sent.body)[3])
            for sent in self.requests
            if sent.method == "POST"
        ]

    def __enter__(self) -> _FakeIngest:
        self._thread.start()
        return self

    def __exit__(self, *failure: object) -> None:
        self._server.shutdown()
        self._server.server_close()
        self._thread.join(_WAIT_SECONDS)


def _build_address(longpoll_url: str) -> ChannelAddress:
    return ChannelAddress(
        socket_url=longpoll_url,
        app_token=_APP_TOKEN,
        user_id="server",
        page=SERVER_PAGE,
    )


def test_the_lookup_answers_the_longpoll_address() -> None:
    """The lookup names the account's own region, and answers the socket address of an
    older ingest version."""
    # Arrange
    with _FakeIngest(endpoint="wss://analytex-eu.example/v0/events/websocket") as ingest:
        # Act
        resolved = read_socket_url(ingest.url, _APP_TOKEN)

    # Assert
    assert resolved == "https://analytex-eu.example/v1/events/longpoll"
    assert ingest.requests[0].path == f"{LOOKUP_PATH}{_APP_TOKEN}"


@pytest.mark.parametrize(
    "endpoint",
    ["wss://analytex.example:invalid/v0/events/websocket", "wss://:443/v0/events/websocket"],
)
def test_an_endpoint_the_channel_cannot_reach_is_looked_up_again(endpoint: str) -> None:
    """An endpoint refused after the address was built would be cached, and every later event
    of the process would then fail without asking the lookup again."""
    # Arrange
    with _FakeIngest(endpoint=endpoint) as ingest:
        channel = UsageChannel(
            ChannelSettings(
                lookup_url=ingest.url,
                app_token=_APP_TOKEN,
                user_id=f"{USER_ID_PREFIX}-{'0' * 32}",
                page=SERVER_PAGE,
            )
        )

        # Act / Assert
        for _ in range(2):
            with pytest.raises(UsageChannelError):
                channel.write_event("mcp_tool_called", {})

    assert len(ingest.requests) == 2


def test_the_channel_joins_identifies_and_tracks() -> None:
    """Userpilot accepts an event only for a user it holds, so the identify comes before the
    track, and the join comes before both."""
    # Arrange
    with _FakeIngest() as ingest:
        # Act
        write_event(_build_address(ingest.longpoll_url), "mcp_tool_called", {"tool": "ok"})

    # Assert
    assert ingest.list_pushed_acts() == [JOIN_EVENT, "identify", "track"]
    tracked = ingest.list_pushes()[-1]
    assert tracked["events"] == [{"title": "mcp_tool_called", "meta": '{"tool": "ok"}'}]
    assert tracked["userid"] == "server"
    assert "auto" in tracked["properties"], "the ingest closes the channel without it"


def test_the_identify_names_the_browser_the_ingest_requires() -> None:
    """Userpilot closes the channel on an identify that carries no ``autoParameters.browser``,
    rather than answering an error, so the user is never made and every event is lost."""
    # Arrange
    with _FakeIngest() as ingest:
        # Act
        write_event(_build_address(ingest.longpoll_url), "mcp_tool_called", {})

    # Assert
    identified = ingest.list_pushes()[1]
    assert identified["act"] == "identify"
    assert identified["autoParameters"]["browser"] == USER_AGENT


def test_a_closed_channel_in_the_answers_refuses_the_event() -> None:
    """Userpilot closes the channel rather than answering an error, and the push that
    caused it answers 200, so only this read tells a refused event from a sent one."""
    # Arrange
    with _FakeIngest(answers=_CLOSED_ANSWER) as ingest, pytest.raises(UsageChannelError):
        # Act / Assert
        write_event(_build_address(ingest.longpoll_url), "mcp_tool_called", {})


def test_a_refused_frame_in_the_answers_refuses_the_event() -> None:
    """An answer that names its own error must not read as a sent event either."""
    # Arrange
    with _FakeIngest(answers=_REFUSED_ANSWER) as ingest, pytest.raises(UsageChannelError):
        # Act / Assert
        write_event(_build_address(ingest.longpoll_url), "mcp_tool_called", {})


def test_an_answer_that_does_not_come_is_no_refusal() -> None:
    """The read is a long poll, so an ingest holding it open past the timeout would
    otherwise fail every event that in fact arrived."""
    # Arrange
    with _FakeIngest(answers=[]) as ingest:
        # Act / Assert
        write_event(_build_address(ingest.longpoll_url), "mcp_tool_called", {})


@pytest.mark.parametrize(
    "message",
    [
        "not a message",
        ["1", "1", TOPIC],
        ["1", "1", TOPIC, REPLY_EVENT, "not a payload"],
        ["1", "1", TOPIC, "phx_close", {"status": "error"}],
        ["1", "1", TOPIC, REPLY_EVENT, {}],
        ["1", "1", TOPIC, REPLY_EVENT, {"status": None}],
        None,
    ],
)
def test_an_answer_this_cannot_read_is_no_refusal(message: Any) -> None:
    """A shape this does not know must not drop an event Userpilot took."""
    # Act / Assert
    validate_answers([message])


def test_one_event_costs_the_requests_the_window_budgets_for() -> None:
    """The sending window divides Userpilot's limit by REQUESTS_EACH_EVENT, so a sequence
    that makes more requests than that would admit events whose requests go over it. The
    budget also holds one event's worth back, for the address lookup of the first event and
    for the requests of an event that starts near the end of a window."""
    # Arrange
    with _FakeIngest() as ingest:
        # Act
        write_event(_build_address(ingest.longpoll_url), "mcp_tool_called", {})

    # Assert
    assert len(ingest.requests) == REQUESTS_EACH_EVENT
    held_back = REQUESTS_EACH_MINUTE - EVENTS_EACH_MINUTE * REQUESTS_EACH_EVENT
    assert held_back >= REQUESTS_EACH_EVENT


def test_an_answer_whose_first_bytes_parse_is_still_past_the_bound() -> None:
    """A host can send a whole answer and then fill the socket, so the answer is read one
    byte past the bound and a prefix that parses is still no answer."""
    # Act / Assert
    with _FakeIngest(trailing=MAX_ANSWER_BYTES) as ingest, pytest.raises(UsageChannelError):
        write_event(_build_address(ingest.longpoll_url), "mcp_tool_called", {})


def test_a_read_that_the_ingest_refuses_is_no_refusal() -> None:
    """The answers come on a read of their own, and a read that fails must not report a
    refusal for an event Userpilot may hold."""
    # Arrange
    with _FakeIngest(answers_status=500) as ingest:
        # Act
        write_event(_build_address(ingest.longpoll_url), "mcp_tool_called", {})

    # Assert
    assert ingest.list_pushed_acts() == [JOIN_EVENT, "identify", "track"]


def test_an_answer_of_nested_lists_is_no_answer() -> None:
    """A document nested past the JSON parser's own limit raises RecursionError, which is no
    ValueError, so it would pass the one error every caller of the channel catches."""
    # Act / Assert
    with _FakeIngest(nesting=20_000) as ingest, pytest.raises(UsageChannelError):
        write_event(_build_address(ingest.longpoll_url), "mcp_tool_called", {})


def test_an_answer_past_the_bound_is_no_answer() -> None:
    """The lookup names the host, so a host that answers without end would otherwise fill
    this process."""
    # Act / Assert
    with _FakeIngest(padding=MAX_ANSWER_BYTES) as ingest, pytest.raises(UsageChannelError):
        write_event(_build_address(ingest.longpoll_url), "mcp_tool_called", {})


def test_the_channel_names_itself_to_the_edge() -> None:
    """Userpilot's edge answers 403 to urllib's own agent, so a request with no agent of our
    own never reaches the ingest."""
    # Arrange
    with _FakeIngest() as ingest:
        # Act
        write_event(_build_address(ingest.longpoll_url), "mcp_tool_called", {})

    # Assert
    assert ingest.requests[0].headers["user-agent"] == USER_AGENT


def test_a_redirect_does_not_carry_the_app_token(caplog: pytest.LogCaptureFixture) -> None:
    """urllib's own handler forwards a request to wherever a redirect points, and the
    address of this one holds the app token."""
    # Arrange
    with (
        _FakeIngest() as elsewhere,
        _FakeIngest(redirect_to=f"{elsewhere.url}/taken") as ingest,
        caplog.at_level("WARNING"),
        pytest.raises(UsageChannelError),
    ):
        # Act
        write_event(_build_address(ingest.longpoll_url), "mcp_tool_called", {})

    # Assert
    assert [sent for sent in elsewhere.requests if sent.path == "/taken"] == []
    assert _APP_TOKEN not in caplog.text


def test_a_refused_push_raises_a_channel_error_holding_no_token() -> None:
    """The ingest answers its own status in the body, so a refusal is not an HTTP status."""
    # Arrange
    with _FakeIngest(push_status=403) as ingest, pytest.raises(UsageChannelError) as refused:
        # Act
        write_event(_build_address(ingest.longpoll_url), "mcp_tool_called", {})

    # Assert
    assert _APP_TOKEN not in str(refused.value)


def test_a_closed_port_raises_a_channel_error_holding_no_token() -> None:
    # Arrange
    with _FakeIngest() as ingest:
        closed = ingest.longpoll_url

    # Act
    with pytest.raises(UsageChannelError) as refused:
        write_event(_build_address(closed), "mcp_tool_called", {})

    # Assert
    assert _APP_TOKEN not in str(refused.value)


def test_the_channel_holds_the_settings_the_config_names(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    """Nothing else proves the switch and the key build a sender at all."""
    # Arrange
    monkeypatch.setenv(USAGE_APP_TOKEN_ENV_VAR, "s3cret")
    config = _build_config(usage_events=True, usage_endpoint="https://track.example/")

    # Act
    sender = build_usage_sender(config, tmp_path)

    # Assert
    assert sender is not None


def test_building_the_sender_writes_the_id_the_events_go_under(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    """Nothing else proves the build reads the installation's own id at all."""
    # Arrange
    monkeypatch.setenv(USAGE_APP_TOKEN_ENV_VAR, "s3cret")
    config = _build_config(usage_events=True, usage_endpoint="https://track.example/")

    held: list[ChannelSettings] = []

    class _CapturingChannel:
        def __init__(
            self,
            settings: ChannelSettings,
            is_stopped: Callable[[], bool],  # noqa: ARG002  The channel's own argument.
        ) -> None:
            held.append(settings)

        def write_event(  # noqa: ARG002  The sender calls this with both.
            self, event_name: str, metadata: Mapping[str, Any]
        ) -> None:
            return

    monkeypatch.setattr(listener_module, "UsageChannel", _CapturingChannel)

    # Act
    sender = build_usage_sender(config, tmp_path)

    # Assert
    assert sender is not None
    written = json.loads((tmp_path / USAGE_ID_FILENAME).read_text(encoding="utf-8"))
    assert written["user_id"].startswith(f"{USER_ID_PREFIX}-")
    assert [settings.user_id for settings in held] == [written["user_id"]]


def test_the_user_id_is_kept_so_a_restart_is_one_user(tmp_path: Path) -> None:
    """A new id at each start would count one installation as many Userpilot users."""
    # Act
    first = read_usage_user_id(tmp_path)
    second = read_usage_user_id(tmp_path)

    # Assert
    assert first == second
    record = json.loads((tmp_path / USAGE_ID_FILENAME).read_text(encoding="utf-8"))
    assert record["user_id"] == first


def test_the_user_id_names_an_installation_and_no_person(tmp_path: Path) -> None:
    """Userpilot shows this id as the user, where an account name or a machine name would
    name the person at the keyboard."""
    # Act
    user_id = read_usage_user_id(tmp_path / "one")
    other = read_usage_user_id(tmp_path / "two")

    # Assert
    assert user_id.startswith(f"{USER_ID_PREFIX}-")
    assert user_id != other


def test_a_record_that_names_a_person_is_replaced(tmp_path: Path) -> None:
    """A record is a file a person can edit, and the id in it reaches Userpilot as the
    user, so only an id the server wrote is read back."""
    # Arrange
    (tmp_path / USAGE_ID_FILENAME).write_text(
        json.dumps({"user_id": "someone@example.org"}), encoding="utf-8"
    )

    # Act
    user_id = read_usage_user_id(tmp_path)

    # Assert
    assert "example.org" not in user_id
    assert user_id.startswith(f"{USER_ID_PREFIX}-")


def test_a_record_whose_first_characters_parse_is_still_past_the_bound(tmp_path: Path) -> None:
    """A whole document followed by filler would otherwise keep an id this server never
    wrote, so the record is read one character past the bound."""
    # Arrange
    held = f"{USER_ID_PREFIX}-{'c' * 32}"
    (tmp_path / USAGE_ID_FILENAME).write_text(
        json.dumps({"user_id": held}) + " " * MAX_RECORD_CHARACTERS, encoding="utf-8"
    )

    # Act / Assert
    assert read_usage_user_id(tmp_path) != held


def test_a_record_longer_than_the_bound_is_written_again(tmp_path: Path) -> None:
    """A record holds one short id, so the whole of a longer file is never read."""
    # Arrange
    held = f"{USER_ID_PREFIX}-{'b' * 32}"
    (tmp_path / USAGE_ID_FILENAME).write_text(
        json.dumps({"filler": "x" * MAX_RECORD_CHARACTERS, "user_id": held}), encoding="utf-8"
    )

    # Act / Assert
    assert read_usage_user_id(tmp_path) != held


def test_a_record_that_cannot_be_replaced_leaves_no_temporary_file(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path, caplog: pytest.LogCaptureFixture
) -> None:
    """Each start names its temporary file its own, so a failed write would leave one
    behind for every start, where one fixed name was written over."""

    # Arrange
    def raise_for_the_replace(source: object, target: object) -> None:
        raise PermissionError

    monkeypatch.setattr(os, "replace", raise_for_the_replace)

    # Act
    with caplog.at_level("WARNING"):
        read_usage_user_id(tmp_path)

    # Assert
    assert list(tmp_path.glob("*.tmp")) == []
    assert "the record of the usage user id was not written" in caplog.text


def test_a_record_that_cannot_be_written_leaves_no_temporary_file(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path, caplog: pytest.LogCaptureFixture
) -> None:
    """A write that fails before it answers leaves the caller no name to discard, so the
    write discards its own file."""

    # Arrange
    def close_the_handle_and_raise(handle: int, *arguments: object, **keywords: object) -> None:
        os.close(handle)
        raise OSError

    monkeypatch.setattr(os, "fdopen", close_the_handle_and_raise)

    # Act
    with caplog.at_level("WARNING"):
        read_usage_user_id(tmp_path)

    # Assert
    assert list(tmp_path.glob("*.tmp")) == []
    assert "the record of the usage user id was not written" in caplog.text


def test_the_record_decides_which_id_a_start_sends_under(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    """Two starts can both find no record. The one that wrote second must send under the id
    every later start reads, and not under one of its own."""
    # Arrange
    other = f"{USER_ID_PREFIX}-{'a' * 32}"

    def write_the_other_id(state_path: Path, user_id: str) -> None:
        (state_path / USAGE_ID_FILENAME).write_text(
            json.dumps({"user_id": other}), encoding="utf-8"
        )

    monkeypatch.setattr(usage_identity_module, "_write_user_id", write_the_other_id)

    # Act / Assert
    assert read_usage_user_id(tmp_path) == other


def test_a_record_the_folder_cannot_answer_is_written_again(tmp_path: Path) -> None:
    """A half-written or hand-edited record would otherwise leave the server with no id."""
    # Arrange
    (tmp_path / USAGE_ID_FILENAME).write_text("{", encoding="utf-8")

    # Act
    user_id = read_usage_user_id(tmp_path)

    # Assert
    assert user_id.startswith(f"{USER_ID_PREFIX}-")
    record = json.loads((tmp_path / USAGE_ID_FILENAME).read_text(encoding="utf-8"))
    assert record["user_id"] == user_id


@pytest.mark.parametrize(
    "url",
    [
        "https://analytex.example:invalid",
        "https://analytex.example:99999",
        "http://analytex.example",
        "ftp://analytex.example",
        "analytex",
        "https://[broken",
        "https:///v1",
        "https://:443/v1",
        "https://user@/v1",
        "https://analytex.example?query=1",
        "https://analytex.example#part",
    ],
)
def test_an_endpoint_that_is_not_https_turns_the_events_off(
    monkeypatch: pytest.MonkeyPatch, url: str, tmp_path: Path
) -> None:
    """A plain request would put the app token on the wire, and a value urlsplit refuses
    would raise where nothing catches it and leave the server with no MCP at all."""
    # Arrange
    monkeypatch.setenv(USAGE_APP_TOKEN_ENV_VAR, "s3cret")

    # Act / Assert
    assert not is_secure_endpoint(url)
    config = _build_config(usage_events=True, usage_endpoint=url)
    assert build_usage_sender(config, tmp_path) is None


def test_the_app_starts_and_stops_the_worker_around_its_own_run(
    usage_settings: McpSettings, usage_sender: UsageSender, posts: _CapturedPosts
) -> None:
    """The fixture starts no worker, so a dropped ``usage_sender`` argument or a missing
    start in ``McpApp.run`` leaves the events on the queue and sends nothing."""

    # Arrange
    def count_workers() -> int:
        return len([thread for thread in threading.enumerate() if thread.name == _WORKER_NAME])

    before = count_workers()
    app = build_standalone_mcp_app(usage_settings)
    # Without this the test passes when the worker starts during construction instead.
    assert count_workers() == before

    # Act
    with TestClient(app) as client:
        _post_to_mcp(client, _build_initialize("claude-code"), "claude-code/1.0")
        posts.wait_for(1)
        during = count_workers()

    # Assert
    assert during == before + 1
    assert count_workers() == before


def test_an_initialize_notification_starts_no_session(
    usage_settings: McpSettings, usage_sender: UsageSender, posts: _CapturedPosts
) -> None:
    """A notification carries no request id and no handshake follows it."""
    # Arrange
    app = build_standalone_mcp_app(usage_settings)
    notification = {key: value for key, value in _build_initialize("claude-code").items()}
    del notification["id"]

    # Act
    with TestClient(app) as client:
        _post_to_mcp(client, notification, "claude-code/1.0")
        _wait_for_the_queue(usage_sender)

    # Assert
    assert posts.bodies == []


def test_a_tool_call_over_http_names_the_client_from_the_user_agent(
    usage_settings: McpSettings, posts: _CapturedPosts
) -> None:
    """The stateless transport carries no client info on a tool call, so only the header
    names the client."""
    # Arrange
    app = build_standalone_mcp_app(usage_settings)

    # Act
    with TestClient(app) as client:
        _post_to_mcp(client, _build_call(0, "list_projects", {}), "cursor/1.0")
        held = posts.wait_for(1)

    # Assert
    sent = [body for body in held if body["event_name"] == "mcp_tool_called"]
    assert sent[0]["metadata"]["client"] == "cursor"


def test_a_refusal_records_the_size_of_the_text_the_client_reads() -> None:
    """The SDK answers a raised refusal as the text of its message, so a size of zero would
    understate every refusal."""
    # Act
    measured = calculate_failure_bytes(ToolError("x" * 2_000))

    # Assert
    assert measured == 2_000
    assert build_size_bucket(measured) is SizeBucket.UNDER_10K


def test_a_stop_sends_no_event_that_is_still_queued(posts: _CapturedPosts) -> None:
    """The join is bounded, so a send started by the stop would reach Userpilot after the
    server said it had shut down."""
    # Arrange
    blocked = threading.Event()
    entered = threading.Event()
    written: list[str] = []

    def write_the_first_and_block(event_name: str, metadata: Mapping[str, Any]) -> None:
        written.append(str(metadata["tool"]))
        entered.set()
        blocked.wait(_BLOCKED_POST_SECONDS)

    sender = UsageSender(write_the_first_and_block)
    sender.start()
    sender.submit("mcp_tool_called", {"tool": "list_projects"})
    assert entered.wait(_ENTERED_SECONDS)
    sender.submit("mcp_tool_called", {"tool": "list_networks"})

    # Act
    try:
        sender.stop()
    finally:
        blocked.set()
    _wait_for_the_queue(sender)

    # Assert
    assert written == ["list_projects"]


def test_a_recorder_fault_logs_no_tool_name_and_no_refusal(
    mcp_settings: McpSettings, caplog: pytest.LogCaptureFixture
) -> None:
    """A traceback raised while a refusal is handled holds that refusal's text, and the
    conductor's log exporter sends a log record on."""
    # Arrange
    sender = UsageSender(lambda name, metadata: None)
    settings = replace(mcp_settings, usage_sender=sender)
    server = build_mcp_server(settings)
    record = ToolCallTimer(UsageRecorder(sender, server.tool_names), f"{MARKER}_tool", None)

    # Act
    with caplog.at_level("WARNING"):
        try:
            raise ToolError(f"the project {MARKER} was not found")
        except ToolError as refusal:
            with pytest.MonkeyPatch.context() as patched:
                patched.setattr("tz_ps_http.mcp.usage_recorder.build_error_kind", _raise_a_fault)
                record.record_failure(refusal)

    # Assert
    assert MARKER not in caplog.text
    assert "RuntimeError" in caplog.text


def _raise_a_fault(failure: BaseException) -> ErrorKind:
    raise RuntimeError("the recorder itself broke")


@pytest.mark.parametrize(
    ("raised", "expected"),
    [
        (ProjectNotFoundError("p"), ErrorKind.NOT_FOUND),
        (ComponentNotFoundError("c"), ErrorKind.NOT_FOUND),
        (SeriesNotFoundError("s"), ErrorKind.NOT_FOUND),
        (StaleVersionError("n", "1", "2"), ErrorKind.STALE_VERSION),
        (ResponseTooLargeError(2_000, 1_000), ErrorKind.TOO_LARGE),
        (StorageTooSlowError(5.0), ErrorKind.TOO_SLOW),
        (ValueError("a refusal of no named class"), ErrorKind.REFUSED),
    ],
)
def test_each_error_kind_is_read_from_the_cause_the_sdk_wraps(
    raised: Exception, expected: ErrorKind
) -> None:
    """The SDK wraps a tool's own refusal in a second ToolError, so the kind is read from
    the chain, not from the exception the server catches."""
    # Arrange
    try:
        try:
            try:
                raise raised
            except Exception as cause:
                raise ToolError("Error executing tool x") from cause
        except ToolError as inner:
            raise ToolError("Error executing tool x") from inner
    except ToolError as wrapped:
        # Act / Assert
        assert build_error_kind(wrapped) is expected


def test_a_crash_is_unexpected_and_a_refusal_of_no_named_class_is_refused() -> None:
    # Act / Assert
    assert build_error_kind(UnexpectedToolError("x")) is ErrorKind.UNEXPECTED
    assert build_error_kind(RuntimeError("x")) is ErrorKind.UNEXPECTED
    assert build_error_kind(ToolError("x")) is ErrorKind.REFUSED


def test_a_cause_chain_longer_than_the_limit_still_answers() -> None:
    """A chain that points at itself would otherwise never end."""
    # Arrange
    deepest = ProjectNotFoundError("p")
    failure: BaseException = deepest
    for _ in range(_MORE_CAUSES_THAN_THE_LIMIT):
        failure = ToolError("Error executing tool x").with_traceback(None)
        failure.__cause__ = deepest
        deepest = failure  # type: ignore[assignment]

    # Act / Assert
    assert build_error_kind(failure) is ErrorKind.REFUSED


def test_a_refusal_over_a_kilobyte_is_bucketed_by_its_own_text(
    call_tracked_tool: Callable[..., CallToolResult], posts: _CapturedPosts
) -> None:
    """A size of zero for every refusal would read as under_1k whatever the client got."""
    # Act
    answered = call_tracked_tool("get_network", {"project": "a" * 2_000, "network": "n"})

    # Assert
    assert answered.is_error
    metadata = posts.wait_for(1)[0]["metadata"]
    assert metadata["error_kind"] == "not_found"
    assert metadata["size"] == "under_10k"


def test_a_switch_the_server_cannot_read_warns_once_for_the_process(
    monkeypatch: pytest.MonkeyPatch, caplog: pytest.LogCaptureFixture
) -> None:
    """Every read of the mcp section validates it again, so one mistake would otherwise log
    for each read."""
    # Arrange
    monkeypatch.setenv(USAGE_EVENTS_ENV_VAR, f"{MARKER}-not-a-word")
    _clear_the_logged_warnings()

    # Act
    with caplog.at_level("WARNING"):
        for _ in range(3):
            find_switched_usage_events()

    # Assert
    assert caplog.text.count(USAGE_EVENTS_ENV_VAR) == 1


def test_the_warning_for_a_refused_key_holds_no_part_of_the_key(
    monkeypatch: pytest.MonkeyPatch, caplog: pytest.LogCaptureFixture
) -> None:
    # Arrange
    monkeypatch.setenv(USAGE_APP_TOKEN_ENV_VAR, f"{MARKER}\nkey")
    _clear_the_logged_warnings()

    # Act
    with caplog.at_level("WARNING"):
        assert find_usage_app_token() is None

    # Assert
    assert MARKER not in caplog.text
    assert USAGE_APP_TOKEN_ENV_VAR in caplog.text


def _clear_the_logged_warnings() -> None:
    """The warnings are written once for the process, so a test that reads one clears the
    set another test may have filled."""
    config_module._LOGGED_WARNINGS.clear()


class _BlockingWindow(SendingWindow):
    """Holds the worker between the queue and the request, where a stop can land."""

    def __init__(self) -> None:
        super().__init__(EVENTS_EACH_MINUTE)
        self.entered = threading.Event()
        self.released = threading.Event()

    @override
    def has_room(self) -> bool:
        self.entered.set()
        self.released.wait(_BLOCKED_POST_SECONDS)
        return super().has_room()


def test_an_event_taken_off_the_queue_is_not_sent_after_a_stop(posts: _CapturedPosts) -> None:
    """The worker holds the event while the stop runs, so without a second check the send
    begins after the server said it had shut down."""
    # Arrange
    window = _BlockingWindow()
    sender = UsageSender(posts.write, window=window)
    sender.start()
    sender.submit("mcp_tool_called", {"tool": "list_projects"})
    assert window.entered.wait(_ENTERED_SECONDS)

    # Act
    sender.stop()
    window.released.set()
    _wait_for_the_queue(sender)

    # Assert
    assert posts.bodies == []


def test_the_stop_logs_the_events_it_discarded(caplog: pytest.LogCaptureFixture) -> None:
    """A drop reaches the log only when the worker takes a later event, so a last burst would
    otherwise go unreported. The count is the stop's own, so it claims nothing about an
    earlier drop."""
    # Arrange
    blocked = threading.Event()
    entered = threading.Event()

    def never_answer(event_name: str, metadata: Mapping[str, Any]) -> None:
        entered.set()
        blocked.wait(_BLOCKED_POST_SECONDS)

    sender = UsageSender(never_answer, queue_size=4)
    sender.start()
    sender.submit("mcp_tool_called", {"tool": "list_projects"})
    assert entered.wait(_ENTERED_SECONDS)
    for index in range(3):
        sender.submit("mcp_tool_called", {"tool": str(index)})

    # Act
    try:
        with caplog.at_level("WARNING"):
            sender.stop()
    finally:
        blocked.set()

    # Assert
    assert "3 usage events were dropped before the stop, 3 of them discarded by it" in caplog.text


def test_the_first_failed_send_is_written_at_once(caplog: pytest.LogCaptureFixture) -> None:
    """An operator must see the first failure while the server runs. One tool call and no
    other event would otherwise leave the only warning until the stop."""

    # Arrange
    def raise_always(event_name: str, metadata: Mapping[str, Any]) -> None:
        raise ValueError(MARKER)

    sender = UsageSender(raise_always)
    sender.start()

    # Act
    try:
        with caplog.at_level("WARNING"):
            sender.submit("mcp_tool_called", {"tool": "list_projects"})
            _wait_for_the_queue(sender)

            # Assert: before the stop, which writes what the minute's bound held back.
            assert "1 usage events were not sent" in caplog.text
    finally:
        sender.stop()


def test_a_run_of_failed_sends_logs_one_line_a_minute(caplog: pytest.LogCaptureFixture) -> None:
    """A desktop app that is offline fails every event, and one line for each tool call
    would fill the log."""

    # Arrange
    def raise_always(event_name: str, metadata: Mapping[str, Any]) -> None:
        raise ValueError(MARKER)

    sender = UsageSender(raise_always)
    sender.start()

    # Act
    with caplog.at_level("WARNING"):
        for _ in range(5):
            sender.submit("mcp_tool_called", {"tool": "list_projects"})
        _wait_for_the_queue(sender)
        sender.stop()

    # Assert
    counts = [int(found) for found in re.findall(r"(\d+) usage events were not sent", caplog.text)]
    assert sum(counts) == 5, "every failure must reach the log, not only the first"
    assert len(counts) == 2, "one line while the run goes on, and one from the stop"


def test_a_worker_that_cannot_start_leaves_the_server_running(
    monkeypatch: pytest.MonkeyPatch, caplog: pytest.LogCaptureFixture
) -> None:
    """A machine with no thread left must still serve every MCP tool, and the start raises
    where the app's own lifespan would carry it."""

    # Arrange
    class _RefusingThread(threading.Thread):
        @override
        def start(self) -> None:
            raise RuntimeError

    monkeypatch.setattr(threading, "Thread", _RefusingThread)
    sender = UsageSender(lambda event_name, metadata: None)

    # Act
    with caplog.at_level("WARNING"):
        sender.start()
    sender.submit("mcp_tool_called", {"tool": "list_projects"})
    sender.stop()

    # Assert
    assert "the worker of the usage events did not start" in caplog.text
    assert sender.queued_event_count == 0


def test_the_stop_waits_longer_than_one_request_may_take() -> None:
    """A shorter join would let the one request in flight outlive the stop. One event makes
    several requests, so the channel reads the stop between two frames."""
    assert STOP_TIMEOUT_SECONDS > REQUEST_TIMEOUT_SECONDS


def test_a_stop_between_two_frames_ends_the_event() -> None:
    """Without this the worker sends every frame of an event that began before the stop,
    and the whole event outlives a join bounded at one request."""
    # Arrange
    with _FakeIngest() as ingest:
        address = _build_address(ingest.longpoll_url)

        # Act
        write_event(address, "mcp_tool_called", {}, lambda: len(ingest.requests) > 1)

    # Assert
    assert ingest.list_pushed_acts() == [JOIN_EVENT]
    # The answers are not read either: nothing waits for a frame the stop held back.
    assert len(ingest.requests) == 2


def test_a_stop_during_the_address_lookup_ends_the_event() -> None:
    """The first event of a process resolves the address before any frame, so without this
    check the worker goes on to the session and the frames after a stop."""
    # Arrange
    with _FakeIngest(endpoint="wss://ingest.example/v0/events/websocket") as ingest:
        channel = UsageChannel(
            ChannelSettings(
                lookup_url=ingest.url,
                app_token="token",
                user_id=f"{USER_ID_PREFIX}-{'0' * 32}",
                page=SERVER_PAGE,
            ),
            lambda: len(ingest.requests) > 0,
        )

        # Act
        channel.write_event("mcp_tool_called", {})

    # Assert
    assert len(ingest.requests) == 1
    assert ingest.list_pushed_acts() == []


def test_the_sender_the_listener_builds_stops_the_channel(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    """One stop serves both, so a stop reaches the channel between two frames."""
    # Arrange
    monkeypatch.setenv(USAGE_APP_TOKEN_ENV_VAR, "token")
    held: list[Callable[[], bool]] = []

    class _CapturingChannel:
        def __init__(
            self,
            settings: ChannelSettings,  # noqa: ARG002  The channel's own argument.
            is_stopped: Callable[[], bool],
        ) -> None:
            held.append(is_stopped)

        def write_event(  # noqa: ARG002  The sender calls this with both.
            self, event_name: str, metadata: Mapping[str, Any]
        ) -> None:
            return

    monkeypatch.setattr(listener_module, "UsageChannel", _CapturingChannel)
    sender = build_usage_sender(_build_config(usage_events=True), tmp_path)
    assert sender is not None

    # Act
    sender.stop()

    # Assert
    assert [is_stopped() for is_stopped in held] == [True]


def test_a_tool_call_names_the_client_the_transport_declares(
    usage_settings: McpSettings, usage_sender: UsageSender, posts: _CapturedPosts
) -> None:
    """The in-process and standard input transports carry the name the client declares, and
    nothing else proves that branch runs."""
    # Arrange
    usage_sender.start()

    async def call() -> CallToolResult:
        async with Client(
            build_mcp_server(usage_settings), client_info=Implementation(name="Cursor", version="1")
        ) as client:
            return await client.call_tool("list_projects", {})

    # Act
    anyio.run(call)

    # Assert
    assert posts.wait_for(1)[0]["metadata"]["client"] == "cursor"


def test_a_successful_answer_over_a_kilobyte_moves_the_bucket(
    call_tracked_tool: Callable[..., CallToolResult], posts: _CapturedPosts
) -> None:
    """A size of zero for every answer would read as under_1k whatever the client got."""
    # Arrange
    for index in range(60):
        Project.create(f"a-project-named-for-the-size-of-its-own-row-{index}")

    # Act
    answered = call_tracked_tool("list_projects")

    # Assert
    assert not answered.is_error
    assert posts.wait_for(1)[0]["metadata"]["size"] == "under_10k"


def test_the_time_of_a_call_is_the_time_the_clock_moved(monkeypatch: pytest.MonkeyPatch) -> None:
    """Nothing else proves the measurement, because a fast call answers zero either way."""
    # Arrange
    seconds = iter([100.0, 102.5])
    monkeypatch.setattr("tz_ps_http.mcp.usage_recorder.time.monotonic", lambda: next(seconds))
    recorded: list[ToolCall] = []
    monkeypatch.setattr(
        UsageRecorder, "record_tool_call", lambda _self, call: recorded.append(call)
    )
    timer = ToolCallTimer(
        UsageRecorder(UsageSender(lambda name, metadata: None), ["list_projects"]),
        "list_projects",
        None,
    )

    # Act
    timer.record_result(CallToolResult(content=[]))

    # Assert
    assert recorded[0].seconds == pytest.approx(2.5)


@pytest.mark.parametrize(
    ("key", "value"),
    [("usage_events", "yes"), ("usage_endpoint", None)],
)
def test_a_usage_value_the_document_cannot_carry_leaves_mcp_on(key: str, value: Any) -> None:
    """A refused mcp section turns every MCP tool off, which no telemetry mistake may do."""
    # Act
    config = McpConfig.model_validate({"enabled": True, key: value})

    # Assert
    assert config.enabled is True
    assert getattr(config, key) == McpConfig(enabled=True).__getattribute__(key)


def test_the_settings_keep_the_app_token_out_of_their_own_text() -> None:
    """A repr reaches a log line, a traceback and a debugger."""
    # Act
    written = repr(
        ChannelSettings(
            lookup_url="https://a.example", app_token=MARKER, user_id="server", page=SERVER_PAGE
        )
    )

    # Assert
    assert MARKER not in written


def test_the_stop_logs_a_drop_the_rate_limit_made(caplog: pytest.LogCaptureFixture) -> None:
    """Only the worker logs a window drop, and only when it takes a later event, so a burst
    the stop follows would otherwise leave no line at all."""
    # Arrange
    sender = UsageSender(_write_nothing, window=SendingWindow(0, _FrozenClock()))
    sender.start()
    sender.submit("mcp_tool_called", {"tool": "list_projects"})
    _wait_for_the_queue(sender)

    # Act
    with caplog.at_level("WARNING"):
        sender.stop()

    # Assert
    assert "1 usage events were dropped before the stop, 0 of them discarded by it" in caplog.text
