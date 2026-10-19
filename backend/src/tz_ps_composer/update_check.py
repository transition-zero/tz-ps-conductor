from __future__ import annotations

import json
import logging
import re
import shutil
import subprocess
import threading
import time
import urllib.request
from dataclasses import dataclass

from tz_ps_composer.release import Release, ReleaseChannel

logger = logging.getLogger(__name__)

REPOSITORY = "transition-zero/tz-ps-composer"
RELEASES_PATH = f"repos/{REPOSITORY}/releases?per_page=100"
RELEASES_URL = f"https://api.github.com/{RELEASES_PATH}"
GH_EXECUTABLE = "gh"

LOOKUP_TIMEOUT_SECONDS = 3.0
FOUND_CACHE_SECONDS = 60 * 60
FAILED_CACHE_SECONDS = 5 * 60

_STABLE_TAG = re.compile(r"v(\d+)\.(\d+)\.(\d+)")
_NIGHTLY_TAG = re.compile(r"v(\d+)\.(\d+)\.(\d+)-nightly\.(\d{8})")
_RUNNING = re.compile(r"(\d+)\.(\d+)\.(\d+)(?:\.dev(\d{8}))?")

_clock = time.monotonic

# Held across the lookup so concurrent requests on a cold cache share one call to GitHub.
_lock = threading.Lock()
_cached: tuple[float, list[NewerRelease]] | None = None
_has_warned = False


@dataclass(frozen=True)
class NewerRelease:
    version: str
    tag: str
    url: str
    order: tuple[int, int, int, int, int]

    @property
    def is_stable(self) -> bool:
        return self.order[3] == 1


def find_newer_release(running: Release) -> NewerRelease | None:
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
    global _cached, _has_warned
    with _lock:
        _cached = None
        _has_warned = False


def _list_cached_releases() -> list[NewerRelease]:
    global _cached
    with _lock:
        if _cached is not None and _clock() < _cached[0]:
            return _cached[1]
        releases, lifetime = _look_up_releases()
        _cached = (_clock() + lifetime, releases)
        return releases


def _look_up_releases() -> tuple[list[NewerRelease], float]:
    global _has_warned
    try:
        entries = _read_release_entries()
    except (OSError, subprocess.SubprocessError, ValueError) as error:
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
        headers={"Accept": "application/vnd.github+json", "User-Agent": "tz-ps-composer"},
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
    if nightly := _NIGHTLY_TAG.fullmatch(tag):
        return _build_nightly(nightly, tag, url)
    return None


def _build_stable(matched: re.Match[str], tag: str, url: str) -> NewerRelease:
    major, minor, patch = (int(part) for part in matched.groups())
    return NewerRelease(f"{major}.{minor}.{patch}", tag, url, (major, minor, patch, 1, 0))


def _build_nightly(matched: re.Match[str], tag: str, url: str) -> NewerRelease:
    major, minor, patch, date = matched.groups()
    order = (int(major), int(minor), int(patch), 0, int(date))
    return NewerRelease(f"{major}.{minor}.{patch}.dev{date}", tag, url, order)


def _read_running_order(version: str) -> tuple[int, int, int, int, int] | None:
    matched = _RUNNING.fullmatch(version)
    if matched is None:
        return None
    major, minor, patch, date = matched.groups()
    return (int(major), int(minor), int(patch), 0 if date else 1, int(date or 0))


def _is_on_channel(release: NewerRelease, channel: ReleaseChannel) -> bool:
    return channel is ReleaseChannel.NIGHTLY or release.is_stable
