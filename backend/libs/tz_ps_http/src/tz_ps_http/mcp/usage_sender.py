"""One background worker that carries usage events to Userpilot.

A tool call must never wait for Userpilot, so ``UsageSender.submit`` only puts the event on
a bounded queue. The worker holds the whole cost: the address it resolves, the requests it
makes and every failure it logs. ``usage_channel.py`` holds the protocol itself.
"""

from __future__ import annotations

import logging
import queue
import threading
import time
import urllib.parse
from collections import deque
from collections.abc import Callable, Mapping
from dataclasses import dataclass
from typing import Any

from tz_ps_http.mcp.usage_channel import REQUEST_TIMEOUT_SECONDS, REQUESTS_EACH_EVENT

logger = logging.getLogger(__name__)

REQUESTS_EACH_MINUTE = 600
"""Userpilot's limit for one token."""
EVENTS_EACH_MINUTE = (REQUESTS_EACH_MINUTE - REQUESTS_EACH_EVENT) // REQUESTS_EACH_EVENT
"""One event costs several requests, so the window counts events against the share of
Userpilot's limit they can take. It holds one event's worth of that limit back, because an
event is counted when it starts: the first event of a process also resolves the address,
and the requests of an event that starts near the end of one window fall in the next."""
WINDOW_SECONDS = 60.0
QUEUE_SIZE = 1_000
STOP_TIMEOUT_SECONDS = REQUEST_TIMEOUT_SECONDS + 1.0
"""Longer than one request. The channel reads the stop between two frames, so the worker
has one request left to finish, never the whole event."""
_DROP_LOG_SECONDS = 60.0

_clock = time.monotonic

type WriteEvent = Callable[[str, Mapping[str, Any]], None]


@dataclass(frozen=True)
class QueuedEvent:
    name: str
    metadata: Mapping[str, Any]


class SendingWindow:
    """At most ``limit`` events in any ``WINDOW_SECONDS``, counted over the events
    themselves so that no burst can exceed Userpilot's own limit."""

    def __init__(
        self, limit: int = EVENTS_EACH_MINUTE, clock: Callable[[], float] = _clock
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
        write: WriteEvent,
        *,
        stop: threading.Event | None = None,
        queue_size: int = QUEUE_SIZE,
        window: SendingWindow | None = None,
    ) -> None:
        self._write = write
        # The channel reads this too, so a stop ends the event between two of its frames.
        self._stop = stop if stop is not None else threading.Event()
        self._queue: queue.Queue[QueuedEvent | None] = queue.Queue(maxsize=queue_size)
        self._window = window if window is not None else SendingWindow()
        self._lock = threading.Lock()
        self._dropped = 0
        self._failed = 0
        self._failure_kind = ""
        self._logged_drops_at = _clock()
        self._logged_failures_at: float | None = None
        self._worker: threading.Thread | None = None
        self._handled = threading.Event()
        self._handled.set()

    @property
    def is_worker_running(self) -> bool:
        """False when no thread carries the events, so a caller pays for no thread of its
        own to stop one: a stop is blocking only while a worker runs."""
        with self._lock:
            return self._worker is not None

    @property
    def queued_event_count(self) -> int:
        return self._queue.qsize()

    @property
    def dropped_event_count(self) -> int:
        with self._lock:
            return self._dropped

    @property
    def is_every_event_handled(self) -> bool:
        return self._handled.is_set()

    def start(self) -> None:
        with self._lock:
            if self._worker is not None or self._stop.is_set():
                return
            worker = threading.Thread(
                target=self._run_until_stopped, name="mcp-usage-events", daemon=True
            )
            try:
                worker.start()
            except RuntimeError:
                # Usage events are worth no failed start, and a stopped sender drops them.
                self._stop.set()
                logger.warning("the worker of the usage events did not start")
                return
            self._worker = worker

    def submit(self, event_name: str, metadata: Mapping[str, Any]) -> None:
        event = QueuedEvent(name=event_name, metadata=dict(metadata))
        with self._lock:
            if self._stop.is_set():
                return
            self._handled.clear()
            self._add_with_room_made(event)

    def stop(self) -> None:
        """Blocking, so an event loop calls it from a worker thread. A queued event is
        dropped rather than sent: the join is bounded, so a send started here would outlive
        the stop and reach Userpilot after the server said it had shut down."""
        with self._lock:
            if self._stop.is_set():
                return
            self._stop.set()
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
        self._log_the_failed_count()

    def _discard_the_queue(self) -> int:
        """The caller holds the lock. The count is its own, because the running count holds
        every earlier drop a later event would have logged."""
        discarded = 0
        while self._discard_oldest():
            discarded += 1
        return discarded

    def _add_with_room_made(self, event: QueuedEvent | None) -> None:
        """The caller holds the lock. Only the worker takes an event off, so a put that
        follows the room this makes cannot find the queue full again."""
        while True:
            try:
                self._queue.put_nowait(event)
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
            event = self._queue.get()
            try:
                if event is None:
                    return
                self._log_the_dropped_events()
                self._log_the_failed_sends()
                self._write_within_the_limit(event)
            finally:
                self._queue.task_done()
                with self._lock:
                    if self._queue.empty():
                        self._handled.set()

    def _write_within_the_limit(self, event: QueuedEvent) -> None:
        # Outside the lock: only the worker reads the window, and a stop must never wait
        # for it.
        if not self._window.has_room():
            with self._lock:
                self._dropped += 1
            return
        with self._lock:
            if self._stop.is_set():
                # A stop that came while this event waited: the join is bounded, so a send
                # begun now could outlive the server.
                self._dropped += 1
                return
            self._window.record_send()
        try:
            self._write(event.name, event.metadata)
        except Exception as failure:
            # The type alone: the address of a refused request holds the app token.
            self._record_the_failed_send(type(failure).__name__)

    def _record_the_failed_send(self, failure_kind: str) -> None:
        with self._lock:
            self._failed += 1
            self._failure_kind = failure_kind
        self._log_the_failed_sends()

    def _log_the_failed_sends(self) -> None:
        """The first failure is written at once, and the count once a minute after it: a
        desktop app that is offline fails every event, and would otherwise write one line
        for each tool call."""
        with self._lock:
            now = _clock()
            if not self._failed or (
                self._logged_failures_at is not None
                and now - self._logged_failures_at < _DROP_LOG_SECONDS
            ):
                return
            self._logged_failures_at = now
        self._log_the_failed_count()

    def _log_the_failed_count(self) -> None:
        """What the minute's bound held back. The stop writes it after the join, so a
        request that fails inside the join is written too."""
        with self._lock:
            if not self._failed:
                return
            failed, kind = self._failed, self._failure_kind
            self._failed = 0
        logger.warning("%s usage events were not sent, the last of them with %s", failed, kind)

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
    """False for every value the channel cannot reach, including one urlsplit refuses: a
    raised ValueError here would leave the server with no MCP at all."""
    try:
        parsed = urllib.parse.urlsplit(url)
        parsed.port  # noqa: B018  Raises for a port that is not a number in 0 to 65535.
    except ValueError:
        return False
    # The hostname, not the authority: "https://:443" carries a port and no host to reach.
    if parsed.scheme != "https" or not parsed.hostname:
        return False
    # A query or a fragment would come before the appended lookup path.
    return not parsed.query and not parsed.fragment
