from __future__ import annotations

import http.client
import json
import logging
import os
import re
import shutil
import subprocess
import threading
import time
import urllib.request
from dataclasses import dataclass
from typing import Any, ClassVar

from pydantic import ConfigDict, model_validator
from tz_ps_models import Config

from tz_ps_conductor.release import Release, ReleaseChannel

logger = logging.getLogger(__name__)

REPOSITORY = "transition-zero/tz-ps-conductor"
RELEASES_PATH = f"repos/{REPOSITORY}/releases?per_page=100"
RELEASES_URL = f"https://api.github.com/{RELEASES_PATH}"
GH_EXECUTABLE = "gh"
CHECK_RELEASES_ENV_VAR = "TZ_PS_CONDUCTOR_CHECK_RELEASES"

LOOKUP_TIMEOUT_SECONDS = 3.0
FOUND_CACHE_SECONDS = 60 * 60
FAILED_CACHE_SECONDS = 5 * 60

_STABLE_TAG = re.compile(r"v(\d+)\.(\d+)\.(\d+)")
_PRERELEASE_TAG = re.compile(r"v(\d+)\.(\d+)\.(\d+)-(?:(nightly)\.(\d{8})|(rc|beta)\.(\d+))")
_RUNNING = re.compile(r"(\d+)\.(\d+)\.(\d+)(?:(\.dev)(\d{8})|(rc|b)(\d+))?")

# PEP 440's order for one X.Y.Z: dev, then b, then rc, then the release.
_RANK = {
    ReleaseChannel.NIGHTLY: 0,
    ReleaseChannel.BETA: 1,
    ReleaseChannel.RC: 2,
    ReleaseChannel.STABLE: 3,
}
_TAG_CHANNEL = {
    "nightly": ReleaseChannel.NIGHTLY,
    "beta": ReleaseChannel.BETA,
    "rc": ReleaseChannel.RC,
}
_RUNNING_CHANNEL = {
    ".dev": ReleaseChannel.NIGHTLY,
    "b": ReleaseChannel.BETA,
    "rc": ReleaseChannel.RC,
    None: ReleaseChannel.STABLE,
}
_WHEEL_SPELLING = {
    ReleaseChannel.NIGHTLY: ".dev",
    ReleaseChannel.BETA: "b",
    ReleaseChannel.RC: "rc",
}

_clock = time.monotonic

_lock = threading.Lock()
_cached: tuple[float, list[NewerRelease]] | None = None
_lookup_thread: threading.Thread | None = None
_generation = 0
_has_warned = False


class UpdatesConfig(Config):
    key: ClassVar[str] = "updates"

    model_config = ConfigDict(extra="forbid", frozen=True)

    check_releases: bool = True
    """False means no lookup ever runs. `TZ_PS_CONDUCTOR_CHECK_RELEASES`, when set, replaces
    it, so a launcher can switch the check without editing the document."""

    @model_validator(mode="before")
    @classmethod
    def _apply_environment(cls, data: Any) -> Any:
        raw = os.environ.get(CHECK_RELEASES_ENV_VAR, "").strip()
        if not raw or not isinstance(data, dict):
            return data
        return {**data, "check_releases": raw}


@dataclass(frozen=True)
class NewerRelease:
    version: str
    tag: str
    url: str
    order: tuple[int, int, int, int, int]

    @property
    def channel(self) -> ReleaseChannel:
        return next(channel for channel, rank in _RANK.items() if rank == self.order[3])


def find_newer_release(running: Release, *, enabled: bool = True) -> NewerRelease | None:
    """Answers from the cache and never waits on GitHub; a cold or stale cache starts a
    background lookup and answers what it already holds."""
    if not enabled:
        return None
    running_order = _read_running_order(running.version)
    if running_order is None:
        return None
    candidates = [
        candidate
        for candidate in _list_cached_releases()
        if _is_on_channel(candidate, running.channel) and candidate.order > running_order
    ]
    return max(candidates, key=lambda candidate: candidate.order, default=None)


def forget_cached_releases() -> None:
    global _cached, _lookup_thread, _generation, _has_warned
    with _lock:
        _cached = None
        _lookup_thread = None
        _generation += 1
        _has_warned = False


def wait_for_lookup(timeout: float) -> None:
    with _lock:
        thread = _lookup_thread
    if thread is not None:
        thread.join(timeout)


def _list_cached_releases() -> list[NewerRelease]:
    global _lookup_thread
    with _lock:
        if _cached is not None and _clock() < _cached[0]:
            return _cached[1]
        if _lookup_thread is None:
            _lookup_thread = threading.Thread(
                target=_refresh_cache, args=(_generation,), name="release-lookup", daemon=True
            )
            _lookup_thread.start()
        return _cached[1] if _cached is not None else []


def _refresh_cache(generation: int) -> None:
    global _cached, _lookup_thread
    try:
        releases, lifetime = _look_up_releases()
    except Exception:
        logger.exception("the release lookup of %s failed unexpectedly", REPOSITORY)
        releases, lifetime = [], FAILED_CACHE_SECONDS
    with _lock:
        if generation == _generation:
            _cached = (_clock() + lifetime, releases)
            _lookup_thread = None


def _look_up_releases() -> tuple[list[NewerRelease], float]:
    global _has_warned
    try:
        entries = _read_release_entries()
    except (OSError, http.client.HTTPException, subprocess.SubprocessError, ValueError) as error:
        if not _has_warned:
            logger.warning(
                "could not look up newer releases of %s, so none is offered: %s",
                REPOSITORY,
                error,
            )
            _has_warned = True
        return [], FAILED_CACHE_SECONDS
    _has_warned = False
    return _parse_releases(entries), FOUND_CACHE_SECONDS


def _read_release_entries() -> list[object]:
    text = _read_through_gh() or _read_through_rest()
    entries = json.loads(text)
    if not isinstance(entries, list):
        raise ValueError("GitHub did not answer a list of releases")
    return entries


def _read_through_gh() -> str | None:
    executable = shutil.which(GH_EXECUTABLE)
    if executable is None:
        return None
    try:
        completed = subprocess.run(
            [executable, "api", RELEASES_PATH],
            capture_output=True,
            text=True,
            timeout=LOOKUP_TIMEOUT_SECONDS,
            check=False,
        )
    except (OSError, subprocess.SubprocessError):
        return None
    return completed.stdout if completed.returncode == 0 else None


def _read_through_rest() -> str:
    request = urllib.request.Request(
        RELEASES_URL,
        headers={"Accept": "application/vnd.github+json", "User-Agent": "tz-ps-conductor"},
    )
    with urllib.request.urlopen(request, timeout=LOOKUP_TIMEOUT_SECONDS) as response:
        body: str = response.read().decode("utf-8")
    return body


def _parse_releases(entries: list[object]) -> list[NewerRelease]:
    releases = []
    for entry in entries:
        if not isinstance(entry, dict) or entry.get("draft"):
            continue
        release = _build_release(entry)
        if release is not None:
            releases.append(release)
    return releases


def _build_release(entry: dict[str, object]) -> NewerRelease | None:
    tag, url = entry.get("tag_name"), entry.get("html_url")
    if not isinstance(tag, str) or not isinstance(url, str):
        return None
    if not entry.get("prerelease") and (stable := _STABLE_TAG.fullmatch(tag)):
        return _build_stable(stable, tag, url)
    if prerelease := _PRERELEASE_TAG.fullmatch(tag):
        return _build_prerelease(prerelease, tag, url)
    return None


def _build_stable(matched: re.Match[str], tag: str, url: str) -> NewerRelease:
    major, minor, patch = (int(part) for part in matched.groups())
    rank = _RANK[ReleaseChannel.STABLE]
    return NewerRelease(f"{major}.{minor}.{patch}", tag, url, (major, minor, patch, rank, 0))


def _build_prerelease(matched: re.Match[str], tag: str, url: str) -> NewerRelease:
    major, minor, patch, nightly, date, label, number = matched.groups()
    label, number = (nightly, date) if nightly else (label, number)
    channel = _TAG_CHANNEL[label]
    order = (int(major), int(minor), int(patch), _RANK[channel], int(number))
    version = f"{major}.{minor}.{patch}{_WHEEL_SPELLING[channel]}{number}"
    return NewerRelease(version, tag, url, order)


def _read_running_order(version: str) -> tuple[int, int, int, int, int] | None:
    matched = _RUNNING.fullmatch(version)
    if matched is None:
        return None
    major, minor, patch, dev, date, spelling, number = matched.groups()
    spelling, number = (dev, date) if dev else (spelling, number)
    rank = _RANK[_RUNNING_CHANNEL[spelling]]
    return (int(major), int(minor), int(patch), rank, int(number or 0))


def _is_on_channel(release: NewerRelease, channel: ReleaseChannel) -> bool:
    return release.channel in (channel, ReleaseChannel.STABLE)
