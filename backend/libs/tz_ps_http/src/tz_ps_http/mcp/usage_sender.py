"""One background worker that posts usage events to Userpilot's Track API.

A tool call must never wait for Userpilot, so ``UsageSender.send`` only puts the request on
a bounded queue. ``update_check.py`` is the precedent for the daemon thread and the one
warning that a failed lookup logs.
"""

from __future__ import annotations

import json
import logging
import queue
import threading
import time
import urllib.error
import urllib.request
from collections.abc import Callable, Mapping
from dataclasses import dataclass
from typing import Any

logger = logging.getLogger(__name__)

TRACK_PATH = "/v1/track"
API_VERSION = "2020-09-22"
REQUESTS_EACH_MINUTE = 600
"""Userpilot's limit for one token. The Track API takes one event in a request, so events
cannot be batched under it."""
QUEUE_SIZE = 1_000
POST_TIMEOUT_SECONDS = 3.0
STOP_TIMEOUT_SECONDS = 2.0
_DROP_LOG_SECONDS = 60.0
_REFILL_EACH_SECOND = REQUESTS_EACH_MINUTE / 60.0

_clock = time.monotonic

type WriteEvent = Callable[[UsageEndpoint, Mapping[str, Any]], None]
"""Takes the endpoint and the body to post. A test puts its own in."""


@dataclass(frozen=True)
class UsageEndpoint:
    """``user_id`` stands for the server and never for a person: it carries no name, no
    email address and no machine name."""

    url: str
    api_key: str
    user_id: str

    @property
    def track_url(self) -> str:
        return f"{self.url.rstrip('/')}{TRACK_PATH}"


class TokenBucket:
    """``capacity`` requests, refilled at ``capacity`` a minute."""

    def __init__(
        self, capacity: int = REQUESTS_EACH_MINUTE, clock: Callable[[], float] = _clock
    ) -> None:
        self._capacity = float(capacity)
        self._tokens = float(capacity)
        self._clock = clock
        self._read_at = clock()

    def remove_token_if_present(self) -> bool:
        now = self._clock()
        self._tokens = min(
            self._capacity, self._tokens + (now - self._read_at) * _REFILL_EACH_SECOND
        )
        self._read_at = now
        if self._tokens < 1.0:
            return False
        self._tokens -= 1.0
        return True


class UsageSender:
    """Posts each event from one daemon worker. ``stop`` ends the worker, and a sender that
    is stopped drops every later event."""

    def __init__(
        self,
        endpoint: UsageEndpoint,
        write: WriteEvent | None = None,
        *,
        queue_size: int = QUEUE_SIZE,
        bucket: TokenBucket | None = None,
    ) -> None:
        self._endpoint = endpoint
        self._write = write if write is not None else write_usage_event
        self._queue: queue.Queue[Mapping[str, Any] | None] = queue.Queue(maxsize=queue_size)
        self._bucket = bucket if bucket is not None else TokenBucket()
        self._lock = threading.Lock()
        self._dropped = 0
        self._logged_drops_at = _clock()
        self._is_stopped = False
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
        while True:
            try:
                self._queue.put_nowait(body)
                return
            except queue.Full:
                self._discard_oldest()

    def stop(self) -> None:
        with self._lock:
            if self._is_stopped:
                return
            self._is_stopped = True
        self._queue.put(None)
        self._worker.join(STOP_TIMEOUT_SECONDS)

    def _discard_oldest(self) -> None:
        """A full queue loses its oldest event, never the tool call's thread."""
        try:
            self._queue.get_nowait()
        except queue.Empty:
            return
        self._queue.task_done()
        self._record_dropped_event()

    def _run_until_stopped(self) -> None:
        while True:
            body = self._queue.get()
            try:
                if body is None:
                    return
                self._write_within_the_limit(body)
            finally:
                self._queue.task_done()

    def _write_within_the_limit(self, body: Mapping[str, Any]) -> None:
        if not self._bucket.remove_token_if_present():
            self._record_dropped_event()
            return
        try:
            self._write(self._endpoint, body)
        except Exception:
            logger.exception("a usage event was not sent")

    def _record_dropped_event(self) -> None:
        with self._lock:
            self._dropped += 1
            now = _clock()
            if now - self._logged_drops_at < _DROP_LOG_SECONDS:
                return
            dropped, self._dropped, self._logged_drops_at = self._dropped, 0, now
        logger.warning("%s usage events were dropped, because the server sent too many", dropped)


def write_usage_event(endpoint: UsageEndpoint, body: Mapping[str, Any]) -> None:
    """A failed request logs its status code and nothing else. It never logs the body."""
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
        with urllib.request.urlopen(request, timeout=POST_TIMEOUT_SECONDS) as response:  # noqa: S310
            if response.status >= 300:
                logger.warning("Userpilot answered %s for a usage event", response.status)
    except urllib.error.HTTPError as failure:
        logger.warning("Userpilot answered %s for a usage event", failure.code)
    except OSError:
        logger.warning("a usage event did not reach Userpilot")
