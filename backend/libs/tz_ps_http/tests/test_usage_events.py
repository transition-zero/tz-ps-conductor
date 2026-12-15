from __future__ import annotations

import threading
import time
from collections.abc import Callable, Iterator, Mapping, Sequence
from dataclasses import replace
from enum import StrEnum
from pathlib import Path
from typing import Any

import anyio
import pytest
import tz_ps_pypsa  # noqa: F401
from mcp import Client
from mcp.server import MCPServer
from mcp.types import CallToolResult, InputRequiredResult, Tool
from pydantic import ValidationError
from starlette.testclient import TestClient
from tz_ps_http.mcp import MCP_PATH, McpConfig, McpSettings, build_mcp_server
from tz_ps_http.mcp.config import (
    USAGE_API_KEY_ENV_VAR,
    USAGE_EVENTS_ENV_VAR,
    find_usage_api_key,
)
from tz_ps_http.mcp.listener import build_standalone_mcp_app, build_usage_sender
from tz_ps_http.mcp.usage_events import (
    MAX_MILLISECONDS,
    ErrorKind,
    McpClient,
    SessionStarted,
    SizeBucket,
    build_size_bucket,
    build_tool_called_model,
    normalise_client,
)
from tz_ps_http.mcp.usage_sender import (
    REQUESTS_EACH_MINUTE,
    WINDOW_SECONDS,
    SendingWindow,
    UsageEndpoint,
    UsageSender,
)

from tz_ps_conductor import Network, Project

MARKER = "zzmarkerzz"
"""A string no name, no path and no message of this server holds by itself."""

_WAIT_SECONDS = 10.0
_POLL_SECONDS = 0.01
_BLOCKED_POST_SECONDS = 60.0
_ENTERED_SECONDS = 10.0
_WORKER_NAME = "mcp-usage-events"
_ENDPOINT = UsageEndpoint(url="https://analytex.example", api_key="key", user_id="server")


class _CapturedPosts:
    def __init__(self) -> None:
        self._lock = threading.Lock()
        self._bodies: list[Mapping[str, Any]] = []

    def write(self, endpoint: UsageEndpoint, body: Mapping[str, Any]) -> None:
        assert endpoint is _ENDPOINT
        with self._lock:
            self._bodies.append(body)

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


@pytest.fixture
def posts() -> _CapturedPosts:
    return _CapturedPosts()


@pytest.fixture
def usage_settings(mcp_settings: McpSettings, posts: _CapturedPosts) -> Iterator[McpSettings]:
    sender = UsageSender(_ENDPOINT, posts.write)
    sender.start()
    try:
        yield replace(mcp_settings, usage_sender=sender, allows_deletes=True)
    finally:
        sender.stop()


@pytest.fixture
def call_tracked_tool(usage_settings: McpSettings) -> Callable[..., CallToolResult]:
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

    # Assert
    sent = posts.wait_for(1)[0]
    assert sent["event_name"] == "mcp_session_started"
    assert sent["metadata"] == {"client": "claude"}
    assert sent["user_id"] == "server"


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

    # Assert
    assert posts.wait_for(1)[0]["metadata"] == {"client": expected}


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
    call_tracked_tool: Callable[..., CallToolResult], posts: _CapturedPosts
) -> None:
    # Act
    answered = call_tracked_tool(MARKER)

    # Assert
    assert answered.is_error
    time.sleep(0.1)
    assert posts.bodies == []


@pytest.mark.parametrize("allows_deletes", [False, True])
def test_the_registered_tools_are_the_names_the_recorder_keeps(
    mcp_settings: McpSettings, read_tools: Callable[[], dict[str, Tool]], allows_deletes: bool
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

    # Assert
    answered_text = "".join(answers)
    assert "delete_network" in tools, "the tool that destroys data must be in the canary"
    assert answered_text.count(MARKER) > 1, (
        "the canary proves nothing unless the marker reaches the tools' own answers"
    )
    sent = posts.wait_for(len(tools))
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
            assert field.metadata, f"{name} is an unbounded number"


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


def test_the_sender_is_absent_while_the_switch_is_off(monkeypatch: pytest.MonkeyPatch) -> None:
    # Arrange
    monkeypatch.setenv(USAGE_API_KEY_ENV_VAR, "key")

    # Act / Assert
    assert build_usage_sender(_build_config(usage_events=False)) is None


def test_the_sender_is_absent_while_the_environment_holds_no_api_key(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    # Arrange
    monkeypatch.delenv(USAGE_API_KEY_ENV_VAR, raising=False)

    # Act / Assert
    assert build_usage_sender(_build_config(usage_events=True)) is None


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

    def never_answer(endpoint: UsageEndpoint, body: Mapping[str, Any]) -> None:
        blocked.wait(_BLOCKED_POST_SECONDS)

    sender = UsageSender(_ENDPOINT, never_answer)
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
    finally:
        blocked.set()
        sender.stop()

    # Assert
    assert not answered.is_error
    assert elapsed < _BLOCKED_POST_SECONDS / 10


class _FrozenClock:
    def __init__(self) -> None:
        self.seconds = 0.0

    def __call__(self) -> float:
        return self.seconds


def test_the_worker_drops_the_events_above_the_rate_limit(posts: _CapturedPosts) -> None:
    # Arrange
    clock = _FrozenClock()
    sender = UsageSender(_ENDPOINT, posts.write, window=SendingWindow(REQUESTS_EACH_MINUTE, clock))
    sender.start()

    # Act
    try:
        for _ in range(REQUESTS_EACH_MINUTE + 10):
            sender.submit("mcp_tool_called", {"tool": "list_projects"})
    finally:
        sender.stop()

    # Assert
    assert len(posts.bodies) == REQUESTS_EACH_MINUTE


def test_the_rate_limit_holds_across_a_whole_window() -> None:
    """A bucket of tokens that starts full admits almost twice the limit inside the first
    window, because it refills while it is being drained."""
    # Arrange
    clock = _FrozenClock()
    window = SendingWindow(REQUESTS_EACH_MINUTE, clock)
    admitted = 0

    # Act: one send attempt each millisecond of the first window
    for step in range(int(WINDOW_SECONDS) * 1_000):
        clock.seconds = step / 1_000.0
        if window.has_room():
            window.record_send()
            admitted += 1

    # Assert
    assert admitted == REQUESTS_EACH_MINUTE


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


def test_a_dropped_event_does_not_fail_the_tool_call(
    mcp_settings: McpSettings, posts: _CapturedPosts
) -> None:
    # Arrange
    sender = UsageSender(_ENDPOINT, posts.write, window=SendingWindow(0, _FrozenClock()))
    sender.start()
    settings = replace(mcp_settings, usage_sender=sender)

    # Act
    try:

        async def call() -> CallToolResult:
            async with Client(build_mcp_server(settings)) as client:
                return await client.call_tool("list_projects", {})

        answered = anyio.run(call)
    finally:
        sender.stop()

    # Assert
    assert not answered.is_error
    assert posts.bodies == []


def test_a_full_queue_drops_the_oldest_event(posts: _CapturedPosts) -> None:
    """The queue is filled before the worker starts, so what it holds is the policy and not
    a race with the worker."""
    # Arrange
    sender = UsageSender(_ENDPOINT, posts.write, queue_size=2)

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


def _list_endpoint_urls(urls: Sequence[str]) -> list[str]:
    return [UsageEndpoint(url=url, api_key="k", user_id="u").track_url for url in urls]


def test_the_track_url_holds_one_slash(tmp_path: Path) -> None:
    assert _list_endpoint_urls(["https://a.example", "https://a.example/"]) == [
        "https://a.example/v1/track",
        "https://a.example/v1/track",
    ]


def test_a_stop_does_not_wait_for_a_full_queue_and_a_stalled_request(
    posts: _CapturedPosts,
) -> None:
    """A blocking put of the sentinel would wait for a request that may never answer, and
    the server's shutdown would wait with it."""
    # Arrange
    blocked = threading.Event()
    entered = threading.Event()

    def never_answer(endpoint: UsageEndpoint, body: Mapping[str, Any]) -> None:
        entered.set()
        blocked.wait(_BLOCKED_POST_SECONDS)

    sender = UsageSender(_ENDPOINT, never_answer, queue_size=2)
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
    sender = UsageSender(_ENDPOINT, posts.write)
    sender.start()
    sender.stop()

    # Act
    sender.submit("mcp_tool_called", {"tool": "list_projects"})

    # Assert
    time.sleep(0.05)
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
    sender = UsageSender(_ENDPOINT, posts.write)

    # Act
    sender.submit("mcp_tool_called", {"tool": "list_projects"})

    # Assert
    assert count_workers() == before
    assert posts.bodies == []


@pytest.mark.parametrize("key", ["a key with a space", "newline\nkey", "return\rkey", "tab\tkey"])
def test_a_key_a_header_cannot_carry_is_refused(monkeypatch: pytest.MonkeyPatch, key: str) -> None:
    """A refused header puts its whole value in the text of the failure it raises, and that
    text would reach the log."""
    # Arrange
    monkeypatch.setenv(USAGE_API_KEY_ENV_VAR, key)

    # Act / Assert
    assert find_usage_api_key() is None


def test_a_key_a_header_can_carry_is_read(monkeypatch: pytest.MonkeyPatch) -> None:
    # Arrange
    monkeypatch.setenv(USAGE_API_KEY_ENV_VAR, " up-abc123_XYZ ")

    # Act / Assert
    assert find_usage_api_key() == "up-abc123_XYZ"


def test_a_failed_request_logs_no_api_key(
    caplog: pytest.LogCaptureFixture, posts: _CapturedPosts
) -> None:
    # Arrange
    secret = UsageEndpoint(url="https://analytex.example", api_key="s3cret", user_id="server")

    def raise_the_key(endpoint: UsageEndpoint, body: Mapping[str, Any]) -> None:
        raise ValueError(f"Invalid header value b'Token {endpoint.api_key}'")

    sender = UsageSender(secret, raise_the_key)
    sender.start()

    # Act
    with caplog.at_level("WARNING"):
        sender.submit("mcp_tool_called", {"tool": "list_projects"})
        sender.stop()

    # Assert
    assert "s3cret" not in caplog.text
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
    sender = UsageSender(_ENDPOINT, posts.write)
    sender.start()
    server = build_mcp_server(replace(mcp_settings, usage_sender=sender))

    async def ask_for_input(*args: Any, **kwargs: Any) -> InputRequiredResult:
        return InputRequiredResult(request_state="waiting")

    monkeypatch.setattr(MCPServer, "call_tool", ask_for_input)

    # Act
    try:
        answered = anyio.run(lambda: server.call_tool("list_projects", {}))
    finally:
        time.sleep(0.05)
        sender.stop()

    # Assert
    assert isinstance(answered, InputRequiredResult)
    assert posts.bodies == []
