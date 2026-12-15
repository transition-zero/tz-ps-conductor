"""One background worker that posts usage events to Userpilot's Track API.

A tool call must never wait for Userpilot, so ``UsageSender.submit`` only puts the request
on a bounded queue. ``update_check.py`` is the precedent for the daemon thread and the one
warning that a failed lookup logs.
"""

from __future__ import annotations

import json
import logging
import queue
import threading
import time
import urllib.error
import urllib.parse
import urllib.request
from collections import deque
from collections.abc import Callable, Mapping
from dataclasses import dataclass, field
from email.message import Message as HTTPMessage
from typing import IO, Any, override

logger = logging.getLogger(__name__)

TRACK_PATH = "/v1/track"
API_VERSION = "2020-09-22"
REQUESTS_EACH_MINUTE = 600
"""Userpilot's limit for one token. The Track API takes one event in a request, so events
cannot be batched under it."""
WINDOW_SECONDS = 60.0
QUEUE_SIZE = 1_000
POST_TIMEOUT_SECONDS = 3.0
STOP_TIMEOUT_SECONDS = POST_TIMEOUT_SECONDS + 1.0
"""Longer than the request, so the stop waits out the one request that can be in flight."""
_DROP_LOG_SECONDS = 60.0

_clock = time.monotonic

type WriteEvent = Callable[[UsageEndpoint, Mapping[str, Any]], None]


@dataclass(frozen=True)
class UsageEndpoint:
    """``user_id`` stands for the server and never for a person: it carries no name, no
    email address and no machine name."""

    url: str
    api_key: str = field(repr=False)
    user_id: str

    @property
    def track_url(self) -> str:
        """Built from the parsed address: a trailing ``?`` or ``#`` in the configured value
        would otherwise put the track path in a query or a fragment."""
        parsed = urllib.parse.urlsplit(self.url)
        return urllib.parse.urlunsplit(
            (parsed.scheme, parsed.netloc, f"{parsed.path.rstrip('/')}{TRACK_PATH}", "", "")
        )


class SendingWindow:
    """At most ``limit`` sends in any ``WINDOW_SECONDS``, counted over the sends themselves
    so that no burst can exceed Userpilot's own limit."""

    def __init__(
        self, limit: int = REQUESTS_EACH_MINUTE, clock: Callable[[], float] = _clock
    ) -> None:
        self._limit = limit
        self._clock = clock
        self._sent_at: deque[float] = deque()

    def has_room(self) -> bool:
        now = self._clock()
        while self._sent_at and now - self._sent_at[0] >= WINDOW_SECONDS:
            self._sent_at.popleft()
        return len(self._sent_at) < self._limit

    def record_send(self) -> None:
        self._sent_at.append(self._clock())


class UsageSender:
    """``start`` begins the worker and ``stop`` ends it. A sender that is stopped drops
    every later event, and one that was never started holds its events on the queue."""

    def __init__(
        self,
        endpoint: UsageEndpoint,
        write: WriteEvent | None = None,
        *,
        queue_size: int = QUEUE_SIZE,
        window: SendingWindow | None = None,
    ) -> None:
        self._endpoint = endpoint
        self._write = write if write is not None else write_usage_event
        self._queue: queue.Queue[Mapping[str, Any] | None] = queue.Queue(maxsize=queue_size)
        self._window = window if window is not None else SendingWindow()
        self._lock = threading.Lock()
        self._dropped = 0
        self._logged_drops_at = _clock()
        self._is_stopped = False
        self._worker: threading.Thread | None = None
        self._handled = threading.Event()
        self._handled.set()

    @property
    def endpoint(self) -> UsageEndpoint:
        return self._endpoint

    @property
    def queued_event_count(self) -> int:
        return self._queue.qsize()

    @property
    def dropped_event_count(self) -> int:
        with self._lock:
            return self._dropped

    @property
    def is_every_event_handled(self) -> bool:
        """True while the worker holds no event it has not sent or dropped."""
        return self._handled.is_set()

    def start(self) -> None:
        with self._lock:
            if self._worker is not None or self._is_stopped:
                return
            self._worker = threading.Thread(
                target=self._run_until_stopped, name="mcp-usage-events", daemon=True
            )
            self._worker.start()

    def submit(self, event_name: str, metadata: Mapping[str, Any]) -> None:
        body = {
            "user_id": self._endpoint.user_id,
            "event_name": event_name,
            "metadata": dict(metadata),
        }
        with self._lock:
            if self._is_stopped:
                return
            self._handled.clear()
            self._add_with_room_made(body)

    def stop(self) -> None:
        """Blocking, so an event loop calls it from a worker thread. A queued event is
        dropped rather than sent: the join is bounded, so a send started here would outlive
        the stop and reach Userpilot after the server said it had shut down."""
        with self._lock:
            if self._is_stopped:
                return
            self._is_stopped = True
            worker = self._worker
            discarded = self._discard_the_queue()
            self._queue.put_nowait(None)
            dropped, self._dropped = self._dropped, 0
        if dropped:
            logger.warning(
                "%s usage events were dropped before the stop, %s of them discarded by it",
                dropped,
                discarded,
            )
        if worker is not None:
            worker.join(STOP_TIMEOUT_SECONDS)

    def _discard_the_queue(self) -> int:
        """The caller holds the lock. The count is its own, because the running count holds
        every earlier drop a later event would have logged."""
        discarded = 0
        while self._discard_oldest():
            discarded += 1
        return discarded

    def _add_with_room_made(self, body: Mapping[str, Any] | None) -> None:
        """The caller holds the lock. Only the worker takes an event off, so a put that
        follows the room this makes cannot find the queue full again."""
        while True:
            try:
                self._queue.put_nowait(body)
                return
            except queue.Full:
                self._discard_oldest()  # A worker that took one first leaves the room it made.

    def _discard_oldest(self) -> bool:
        """A full queue loses its oldest event, never the tool call's thread. False when the
        worker took the last one first."""
        try:
            self._queue.get_nowait()
        except queue.Empty:
            return False
        self._queue.task_done()
        self._dropped += 1
        return True

    def _run_until_stopped(self) -> None:
        while True:
            body = self._queue.get()
            try:
                if body is None:
                    return
                self._log_the_dropped_events()
                self._write_within_the_limit(body)
            finally:
                self._queue.task_done()
                with self._lock:
                    if self._queue.empty():
                        self._handled.set()

    def _write_within_the_limit(self, body: Mapping[str, Any]) -> None:
        # Outside the lock: only the worker reads the window, and a stop must never wait
        # for it.
        if not self._window.has_room():
            with self._lock:
                self._dropped += 1
            return
        with self._lock:
            if self._is_stopped:
                # A stop that came while this event waited: the join is bounded, so a send
                # begun now could outlive the server.
                self._dropped += 1
                return
            self._window.record_send()
        try:
            self._write(self._endpoint, body)
        except Exception as failure:
            # The type alone: the message of a refused header holds the API key.
            logger.warning("a usage event was not sent (%s)", type(failure).__name__)

    def _log_the_dropped_events(self) -> None:
        """On the worker, never on the tool call's thread, so a slow log handler cannot
        reach a tool call."""
        with self._lock:
            now = _clock()
            if not self._dropped or now - self._logged_drops_at < _DROP_LOG_SECONDS:
                return
            dropped, self._dropped, self._logged_drops_at = self._dropped, 0, now
        logger.warning(
            "%s usage events were dropped, because they came faster than they were sent", dropped
        )


def is_secure_endpoint(url: str) -> bool:
    """False for every value the sender cannot post to, including one urlsplit refuses: a
    raised ValueError here would leave the server with no MCP at all."""
    try:
        parsed = urllib.parse.urlsplit(url)
        parsed.port  # noqa: B018  Raises for a port that is not a number in 0 to 65535.
    except ValueError:
        return False
    if parsed.scheme != "https" or not parsed.netloc:
        return False
    # A query or a fragment would come before the appended track path.
    return not parsed.query and not parsed.fragment


class _RefuseRedirect(urllib.request.HTTPRedirectHandler):
    """urllib forwards the ``Authorization`` header to wherever a redirect points, so a
    redirect would hand the API key to another host."""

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


def write_usage_event(endpoint: UsageEndpoint, body: Mapping[str, Any]) -> None:
    """A failed request logs its status code and nothing else. It never logs the body, and
    never the message of a failure, which can hold the API key."""
    request = urllib.request.Request(  # noqa: S310
        endpoint.track_url,
        data=json.dumps(body).encode(),
        headers={
            "Content-Type": "application/json",
            "Authorization": f"Token {endpoint.api_key}",
            "X-API-Version": API_VERSION,
        },
        method="POST",
    )
    try:
        with _opener.open(request, timeout=POST_TIMEOUT_SECONDS) as response:
            if response.status >= 300:
                logger.warning("Userpilot answered %s for a usage event", response.status)
    except urllib.error.HTTPError as failure:
        logger.warning("Userpilot answered %s for a usage event", failure.code)
    except OSError:
        logger.warning("a usage event did not reach Userpilot")
