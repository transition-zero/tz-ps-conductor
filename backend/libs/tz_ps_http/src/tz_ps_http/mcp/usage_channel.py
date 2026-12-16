"""Userpilot's ingest for an app token, which is the protocol its browser SDK speaks.

The Track API takes a write or admin key, and a desktop release can carry no such
credential: anybody can read the files of an installed app. The app token can ship, because
the page already carries it, so the server sends the way the page does. That protocol is
Phoenix channels, and Userpilot publishes no contract for it.
``docs/specs/2026-12-15-mcp-usage-events-design.md`` records the frames this module was
built from, and how each one was found.
"""

from __future__ import annotations

import http.client
import json
import random
import time
import urllib.error
import urllib.parse
import urllib.request
from collections.abc import Callable, Iterable, Mapping
from dataclasses import dataclass, field
from email.message import Message as HTTPMessage
from functools import partial
from typing import IO, Any, Final, override

LOOKUP_PATH = "/v1/lookups/"
SOCKET_VERSION: Final = "2.0.0"
"""Phoenix's own wire version, which decides that a message is a five-item list."""
SDK_VERSION: Final = "1.9.0"
"""The version the SDK reports to the ingest, which is not the version of its bundle."""
SERVER_PAGE: Final = "https://conductor.local/mcp"
"""The page every event names. The server draws no page, so this stands for the MCP
server itself and never for a place a person visited."""
TOPIC: Final = "events:*"
USER_EVENT: Final = "events:user"
JOIN_EVENT: Final = "phx_join"
USER_AGENT: Final = "tz-ps-conductor"
"""Userpilot's edge answers 403 to urllib's own agent, so the client must name itself."""
REQUEST_TIMEOUT_SECONDS = 3.0
MAX_ANSWER_BYTES = 64 * 1024
"""The lookup names the host that every later request goes to, so each answer is read to a
bound: a host that answers without end would otherwise fill this process. A longer answer is
refused whole, so no prefix of one is read as an answer."""
REQUESTS_EACH_EVENT = 5
"""One event reads a session token, joins the topic, identifies the user, pushes the event
and reads the answers. The sender's window divides Userpilot's own limit by this, so a
burst of events cannot exceed it. Count every request ``write_event`` makes, or the window
admits events whose requests go over the limit."""
REPLY_EVENT: Final = "phx_reply"
CLOSED_EVENT: Final = "phx_error"
"""What a refused frame reaches the reader as. The ingest closes the channel rather than
answering an error, and the close carries no reason."""
_REPLY_OK = "ok"
_STATUS_FIELD = "status"
_MESSAGE_FIELDS = 5
_NEW_SESSION_STATUS = 410
_SESSION_READY_STATUS = 200


class UsageChannelError(Exception):
    """Carries no text of its own: the address holds the app token, and a message built
    from it would reach the log."""


@dataclass(frozen=True)
class ChannelAddress:
    """``page`` stands for the server, so Userpilot reads these events beside the page's
    own. It names no project, no network and no file."""

    socket_url: str
    app_token: str = field(repr=False)
    user_id: str
    page: str


@dataclass(frozen=True)
class ChannelSettings:
    """``user_id`` stands for the server and never for a person: it carries no name, no
    email address and no machine name."""

    lookup_url: str
    app_token: str = field(repr=False)
    user_id: str
    page: str


def _is_never_stopped() -> bool:
    return False


class UsageChannel:
    """Resolves the ingest address once, on the thread that sends the first event, so that
    a server start never waits for Userpilot."""

    def __init__(
        self, settings: ChannelSettings, is_stopped: Callable[[], bool] = _is_never_stopped
    ) -> None:
        self._settings = settings
        self._is_stopped = is_stopped
        self._address: ChannelAddress | None = None

    def write_event(self, event_name: str, metadata: Mapping[str, Any]) -> None:
        address = self._read_address()
        if self._is_stopped():
            # The first event of a process resolves the address, which is its own request.
            return
        write_event(address, event_name, metadata, self._is_stopped)

    def _read_address(self) -> ChannelAddress:
        if self._address is None:
            self._address = ChannelAddress(
                socket_url=read_socket_url(self._settings.lookup_url, self._settings.app_token),
                app_token=self._settings.app_token,
                user_id=self._settings.user_id,
                page=self._settings.page,
            )
        return self._address


def read_socket_url(lookup_url: str, app_token: str) -> str:
    """The address the SDK resolves for a token, which decides the region: an account on
    Userpilot's EU ingest answers an EU host here."""
    answer = _read_json(_build_lookup_url(lookup_url, app_token))
    endpoint = answer.get("endpoint")
    if not isinstance(endpoint, str) or not endpoint:
        raise UsageChannelError
    return _build_longpoll_url(endpoint)


def _build_lookup_url(lookup_url: str, app_token: str) -> str:
    """Built from the parsed address: a trailing ``?`` or ``#`` in the configured value would
    otherwise put the lookup path in a query or a fragment."""
    parsed = urllib.parse.urlsplit(lookup_url)
    path = f"{parsed.path.rstrip('/')}{LOOKUP_PATH}{urllib.parse.quote(app_token)}"
    return urllib.parse.urlunsplit((parsed.scheme, parsed.netloc, path, "", ""))


def _build_longpoll_url(endpoint: str) -> str:
    """The lookup answers the WebSocket address of an older ingest version. The transport
    here is Phoenix's plain-HTTP one, so no dependency carries a socket."""
    without_transport = endpoint.removesuffix("/websocket")
    try:
        parsed = urllib.parse.urlsplit(without_transport.replace("/v0/", "/v1/"))
        parsed.port  # noqa: B018  Raises for a port that is not a number in 0 to 65535.
    except ValueError:
        # Refused here, so the address is never cached and the next event looks it up again.
        raise UsageChannelError from None
    if parsed.scheme not in {"ws", "wss"} or not parsed.hostname:
        raise UsageChannelError
    return urllib.parse.urlunsplit(("https", parsed.netloc, f"{parsed.path}/longpoll", "", ""))


def write_event(
    address: ChannelAddress,
    event_name: str,
    metadata: Mapping[str, Any],
    is_stopped: Callable[[], bool] = _is_never_stopped,
) -> None:
    """One session for one event. A session the ingest forgets between two sparse events
    would otherwise have to be noticed and rebuilt, and the cost here is two more requests."""
    session = _Session(address)
    frames = (
        session.write_join,
        session.write_identity,
        partial(session.write_track, event_name, metadata),
    )
    if _write_the_frames(frames, is_stopped):
        validate_answers(session.list_answers())


def _write_the_frames(frames: Iterable[Callable[[], None]], is_stopped: Callable[[], bool]) -> bool:
    """False when a stop ended the event between two frames, so that the caller reads no
    answer for a frame it did not send. A stop costs the one request in flight, and the
    sender's join is bounded on that."""
    for write_frame in frames:
        if is_stopped():
            return False
        write_frame()
    return not is_stopped()


def validate_answers(messages: Iterable[Any]) -> None:
    """Raises when an answer refuses a frame. A push's own POST answers 200 whether the
    ingest takes the frame or drops the channel, so without this read a refused event
    looks sent, and Userpilot holds nothing. An answer this cannot read is no refusal:
    only a refusal it recognises raises, so a reply whose status is absent or is no word
    passes."""
    for message in messages:
        if not isinstance(message, list) or len(message) != _MESSAGE_FIELDS:
            continue
        event, payload = message[3], message[4]
        if event == CLOSED_EVENT:
            raise UsageChannelError
        if (
            event == REPLY_EVENT
            and isinstance(payload, dict)
            and isinstance(payload.get(_STATUS_FIELD), str)
            and payload[_STATUS_FIELD] != _REPLY_OK
        ):
            raise UsageChannelError


class _Session:
    def __init__(self, address: ChannelAddress) -> None:
        self._address = address
        self._token = _read_session_token(address)
        self._reference = 0
        self._marks = _build_session_marks()

    def list_answers(self) -> list[Any]:
        """One read answers the join, the identify and the track together. Empty when the
        ingest has queued none, and when the read itself fails: a failure here must not
        report a refusal that nothing showed."""
        try:
            received = _read_json(_build_session_url(self._address.socket_url, self._token))
        except UsageChannelError:
            return []
        messages = received.get("messages")
        if not isinstance(messages, list):
            return []
        return [_parse_message(raw) for raw in messages]

    def write_join(self) -> None:
        self._write_message(
            JOIN_EVENT,
            {
                "app_token": self._address.app_token,
                "user_id": self._address.user_id,
                "session_id": self._marks["session_id"],
                "url": self._address.page,
            },
        )

    def write_identity(self) -> None:
        """Userpilot accepts an event only for a user it holds, and this call is what makes
        the server's own user hold."""
        self._write_message(
            USER_EVENT,
            {
                "act": "identify",
                "data": {},
                "auto": {},
                "anonymous": 0,
                "changes": 0,
                **self._build_common_fields(),
            },
        )

    def write_track(self, event_name: str, metadata: Mapping[str, Any]) -> None:
        self._write_message(
            USER_EVENT,
            {
                "act": "track",
                "multi": 1,
                "events": [{"title": event_name, "meta": json.dumps(dict(metadata))}],
                **self._build_common_fields(),
            },
        )

    def _build_common_fields(self) -> dict[str, Any]:
        """``properties.auto`` is read by the ingest for every ``events:user`` message, and
        ``autoParameters.browser`` for every identify. A message without either closes the
        channel rather than answering an error, and the user is never made."""
        return {
            "app_token": self._address.app_token,
            "userid": self._address.user_id,
            "exists": 0,
            "properties": {"auto": self._marks},
            "autoParameters": {
                "browser": USER_AGENT,
                "host name": self._build_host(),
                **self._marks,
            },
            "page": self._address.page,
            "host": self._build_host(),
            "version": SDK_VERSION,
            "_request_id": f"req_{random.randrange(10**15, 10**16)}",  # noqa: S311
        }

    def _build_host(self) -> str:
        return urllib.parse.urlsplit(self._address.page).netloc

    def _write_message(self, event: str, payload: Mapping[str, Any]) -> None:
        self._reference += 1
        message = ["1", str(self._reference), TOPIC, event, dict(payload)]
        answer = _read_json(
            _build_session_url(self._address.socket_url, self._token), json.dumps(message).encode()
        )
        if answer.get("status") != _SESSION_READY_STATUS:
            raise UsageChannelError


def _parse_message(raw: Any) -> Any:
    if not isinstance(raw, str):
        return raw
    try:
        return json.loads(raw)
    except (ValueError, RecursionError):
        return None


def _build_session_marks() -> dict[str, Any]:
    return {
        "tab_session_id": random.randrange(10**8, 10**9),  # noqa: S311
        "session_id": str(random.randrange(10**8, 10**9)),  # noqa: S311
        "client_timestamp": int(time.time() * 1000),
    }


def _read_session_token(address: ChannelAddress) -> str:
    query = urllib.parse.urlencode(
        {"vsn": SOCKET_VERSION, "token": address.app_token, "sdk_version": SDK_VERSION}
    )
    answer = _read_json(f"{address.socket_url}?{query}")
    token = answer.get("token")
    if answer.get("status") != _NEW_SESSION_STATUS or not isinstance(token, str):
        raise UsageChannelError
    return token


def _build_session_url(socket_url: str, session_token: str) -> str:
    query = urllib.parse.urlencode({"vsn": SOCKET_VERSION, "token": session_token})
    return f"{socket_url}?{query}"


class _RefuseRedirect(urllib.request.HTTPRedirectHandler):
    """The app token travels in the address, so a redirect would hand it to another host."""

    @override
    def redirect_request(
        self,
        req: urllib.request.Request,
        fp: IO[bytes],
        code: int,
        msg: str,
        headers: HTTPMessage,
        newurl: str,
    ) -> None:
        return None


_opener = urllib.request.build_opener(_RefuseRedirect)


def _read_json(url: str, body: bytes | None = None) -> Mapping[str, Any]:
    """Every failure becomes ``UsageChannelError`` with no text, because the address of a
    refused request holds the app token."""
    request = urllib.request.Request(  # noqa: S310
        url,
        data=body,
        headers={"Content-Type": "application/json", "User-Agent": USER_AGENT},
        method="GET" if body is None else "POST",
    )
    try:
        with _opener.open(request, timeout=REQUEST_TIMEOUT_SECONDS) as response:
            # One byte past the bound, so a longer answer is known to be longer.
            read = response.read(MAX_ANSWER_BYTES + 1)
            if len(read) > MAX_ANSWER_BYTES:
                raise UsageChannelError
            answer = json.loads(read or b"{}")
    # urllib does not wrap an HTTPException, and a deeply nested answer inside the bound
    # raises RecursionError. Neither is an OSError or a ValueError.
    except (
        urllib.error.URLError,
        OSError,
        ValueError,
        http.client.HTTPException,
        RecursionError,
    ) as failure:
        raise UsageChannelError from failure
    if not isinstance(answer, Mapping):
        raise UsageChannelError
    return answer
