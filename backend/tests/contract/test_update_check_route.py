from __future__ import annotations

import importlib.metadata
import json
import logging
import os
import socket
import sys
import threading
from collections.abc import Generator, Iterator
from contextlib import ExitStack
from dataclasses import dataclass, field
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from typing import Any

import pytest
from fastapi.testclient import TestClient

from tests.support.api_client import build_client, build_config, get
from tests.support.waits import TIMEOUT_SECONDS
from tz_ps_conductor import update_check
from tz_ps_conductor.dependencies import ENV_VAR, clear_dependencies

_DISTRIBUTION = "tz-ps-conductor"
_REPOSITORY_PAGE = "https://github.com/transition-zero/tz-ps-composer/releases/tag"
_STUB_LOOKUP_SECONDS = 60.0


def _releases(tags: str) -> list[dict[str, Any]]:
    return [
        {
            "tag_name": tag,
            "draft": False,
            "prerelease": "-" in tag,
            "html_url": f"{_REPOSITORY_PAGE}/{tag}",
        }
        for tag in (part.strip() for part in tags.split(","))
    ]


def _open_event() -> threading.Event:
    event = threading.Event()
    event.set()
    return event


@dataclass
class GitHubRest:
    status: int = 200
    body: bytes = b"[]"
    requests: list[str] = field(default_factory=list)
    answers: list[str] = field(default_factory=list)
    answer_allowed: threading.Event = field(default_factory=_open_event)


@pytest.fixture
def github_rest(monkeypatch: pytest.MonkeyPatch) -> Generator[GitHubRest]:
    state = GitHubRest()

    class Handler(BaseHTTPRequestHandler):
        def do_GET(self) -> None:
            state.requests.append(self.path)
            state.answer_allowed.wait(10)
            state.answers.append(self.path)
            self.send_response(state.status)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(state.body)))
            self.end_headers()
            self.wfile.write(state.body)

        def log_message(self, format: str, *args: object) -> None:
            pass

    server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    monkeypatch.setattr(update_check, "RELEASES_URL", f"http://127.0.0.1:{server.server_port}/")
    yield state
    state.answer_allowed.set()
    server.shutdown()
    server.server_close()


@dataclass
class ReleaseClock:
    elapsed: float = 0.0


@pytest.fixture
def release_clock(monkeypatch: pytest.MonkeyPatch) -> ReleaseClock:
    clock = ReleaseClock()
    real = update_check._clock
    monkeypatch.setattr(update_check, "_clock", lambda: real() + clock.elapsed)
    return clock


@dataclass
class FakeGh:
    directory: Path
    runs: Path

    def install(self, script: str, monkeypatch: pytest.MonkeyPatch) -> None:
        count = f"with open({str(self.runs)!r}, 'a') as runs:\n    runs.write('run\\n')\n"
        body = f"import sys\n{count}{script}\n"
        (self.directory / "gh_stub.py").write_text(body, encoding="utf-8")
        python = sys.executable
        if os.name == "nt":
            launcher = self.directory / "gh.cmd"
            launcher.write_text(f'@"{python}" "%~dp0gh_stub.py" %*\r\n', encoding="utf-8")
        else:
            launcher = self.directory / "gh"
            launcher.write_text(
                f'#!/bin/sh\nexec "{python}" "$(dirname "$0")/gh_stub.py" "$@"\n', encoding="utf-8"
            )
            launcher.chmod(0o755)
        monkeypatch.setenv("PATH", f"{self.directory}{os.pathsep}{os.environ['PATH']}")
        monkeypatch.setattr(update_check, "GH_EXECUTABLE", "gh")
        # The stub is a cold Python start, which a loaded runner can take past the 3 s the
        # real gh gets; the lookup then falls back to GitHub's REST API.
        monkeypatch.setattr(update_check, "LOOKUP_TIMEOUT_SECONDS", _STUB_LOOKUP_SECONDS)

    def run_count(self) -> int:
        return len(self.runs.read_text().splitlines()) if self.runs.exists() else 0


@pytest.fixture
def fake_gh(tmp_path: Path) -> FakeGh:
    directory = tmp_path / "gh-bin"
    directory.mkdir()
    return FakeGh(directory, tmp_path / "gh-runs")


def _install_distribution_at(monkeypatch: pytest.MonkeyPatch, version: str | None) -> None:
    real = importlib.metadata.version

    def find_version(name: str) -> str:
        if name != _DISTRIBUTION:
            return real(name)
        if version is None:
            raise importlib.metadata.PackageNotFoundError(name)
        return version

    monkeypatch.setattr(importlib.metadata, "version", find_version)


def _log_in_gh_listing(fake_gh: FakeGh, monkeypatch: pytest.MonkeyPatch, tags: str) -> None:
    listing = fake_gh.directory / "releases.json"
    listing.write_text(json.dumps(_releases(tags)), encoding="utf-8")
    fake_gh.install(
        "expected = 'repos/transition-zero/tz-ps-composer/releases'\n"
        "if sys.argv[1:2] == ['api'] and sys.argv[2].startswith(expected):\n"
        f"    sys.stdout.write(open({str(listing)!r}).read())\n"
        "else:\n"
        "    sys.stderr.write('unexpected arguments\\n')\n"
        "    sys.exit(2)",
        monkeypatch,
    )


def _list_releases(github_rest: GitHubRest, tags: str) -> None:
    github_rest.status = 200
    github_rest.body = json.dumps(_releases(tags)).encode()


def _make_github_unreachable(monkeypatch: pytest.MonkeyPatch) -> None:
    with socket.socket() as closed:
        closed.bind(("127.0.0.1", 0))
        port = closed.getsockname()[1]
    monkeypatch.setattr(update_check, "RELEASES_URL", f"http://127.0.0.1:{port}/")


def _set_check_releases(
    monkeypatch: pytest.MonkeyPatch, default_storage: dict[str, object], value: bool
) -> None:
    config = build_config(default_storage, {"updates": {"check_releases": value}})
    monkeypatch.setenv(ENV_VAR, json.dumps(config))
    clear_dependencies()


@pytest.fixture
def stack() -> Iterator[ExitStack]:
    with ExitStack() as held:
        yield held


@pytest.fixture
def update_warnings(
    caplog: pytest.LogCaptureFixture,
) -> Iterator[pytest.LogCaptureFixture]:
    # configure_logging stops its packages' records reaching the root logger, where
    # caplog listens, so the handler goes on the logger that writes the line.
    logger = logging.getLogger(update_check.__name__)
    level = logger.level
    logger.addHandler(caplog.handler)
    logger.setLevel(logging.WARNING)
    yield caplog
    logger.removeHandler(caplog.handler)
    logger.setLevel(level)


def _count_logged(caplog: pytest.LogCaptureFixture) -> int:
    return len([record for record in caplog.records if record.name == update_check.__name__])


def _read_version(client: TestClient) -> Any:
    response = get(client, "/api/version")
    assert response.status_code == 200, response.text
    return response.json()


def _read_version_after_lookup(client: TestClient) -> Any:
    get(client, "/api/version")
    update_check.wait_for_lookup(TIMEOUT_SECONDS)
    return _read_version(client)


def _find_newer(body: Any) -> tuple[str, str] | None:
    newer = body["newer_release"]
    return None if newer is None else (newer["version"], newer["tag"])


@pytest.mark.parametrize(
    ("installed", "tags", "newer"),
    [
        ("1.2.3", "v1.2.3, v1.2.5, v1.2.4", ("1.2.5", "v1.2.5")),
        ("1.2.3", "v1.2.3, v1.2.4-nightly.20261019", None),
        (
            "1.2.4.dev20261001",
            "v1.2.4-nightly.20261010, v1.2.5-nightly.20261012, v1.2.4-nightly.20261020",
            ("1.2.5.dev20261012", "v1.2.5-nightly.20261012"),
        ),
        ("1.2.4.dev20261001", "v1.2.4, v1.2.4-nightly.20261001", ("1.2.4", "v1.2.4")),
        (
            "1.3.0rc1",
            "v1.3.0-rc.2, v1.3.0-beta.3, v1.3.1-nightly.20261101",
            ("1.3.0rc2", "v1.3.0-rc.2"),
        ),
        ("1.3.0rc2", "v1.3.0-rc.2, v1.3.0", ("1.3.0", "v1.3.0")),
        ("1.3.0b1", "v1.3.0-beta.2, v1.3.0-rc.5", ("1.3.0b2", "v1.3.0-beta.2")),
        ("1.3.0b2", "v1.3.0-beta.2, v1.4.0-rc.1, v1.3.0", ("1.3.0", "v1.3.0")),
        ("1.2.3", "v1.3.0-rc.1, v1.3.0-beta.1", None),
        ("1.2.4.dev20261001", "v1.3.0-rc.1, v1.3.0-beta.1", None),
        ("1.3.0rc1", "v1.3.1-nightly.20261101, v1.4.0-beta.1", None),
        ("1.3.0.dev1", "v1.3.0, v1.3.0-nightly.20261101", None),
        ("1.2.3", "v1.2.3, v1.2.2", None),
    ],
    ids=[
        "stable-offered-newest-stable",
        "stable-never-offered-a-nightly",
        "nightly-offered-newest-nightly-by-version",
        "nightly-offered-the-release-it-built-towards",
        "release-candidate-offered-the-next-release-candidate",
        "release-candidate-offered-its-release",
        "beta-offered-the-next-beta",
        "beta-offered-its-release",
        "stable-never-offered-another-label",
        "nightly-never-offered-another-label",
        "release-candidate-never-offered-another-label",
        "nightly-without-its-date-offered-nothing",
        "newest-offered-nothing",
    ],
)
def test_the_gh_listing_offers_the_newest_release_on_the_install_s_channel(
    monkeypatch: pytest.MonkeyPatch,
    fake_gh: FakeGh,
    stack: ExitStack,
    installed: str,
    tags: str,
    newer: tuple[str, str] | None,
) -> None:
    # Arrange
    _install_distribution_at(monkeypatch, installed)
    _log_in_gh_listing(fake_gh, monkeypatch, tags)
    client = build_client(stack)

    # Act
    body = _read_version_after_lookup(client)

    # Assert
    assert _find_newer(body) == newer, body


def test_a_newer_release_names_its_page(
    monkeypatch: pytest.MonkeyPatch, fake_gh: FakeGh, stack: ExitStack
) -> None:
    # Arrange
    _install_distribution_at(monkeypatch, "1.2.3")
    _log_in_gh_listing(fake_gh, monkeypatch, "v1.2.3, v1.2.5, v1.2.4")
    client = build_client(stack)

    # Act
    body = _read_version_after_lookup(client)

    # Assert
    assert body["newer_release"]["url"] == f"{_REPOSITORY_PAGE}/v1.2.5", body


def test_a_source_checkout_is_never_offered_a_release_and_never_asks_github(
    monkeypatch: pytest.MonkeyPatch, fake_gh: FakeGh, stack: ExitStack
) -> None:
    # Arrange
    _install_distribution_at(monkeypatch, None)
    _log_in_gh_listing(fake_gh, monkeypatch, "v9.9.9")
    client = build_client(stack)

    # Act
    body = _read_version_after_lookup(client)

    # Assert
    assert body["newer_release"] is None, body
    assert fake_gh.run_count() == 0


def test_a_later_read_within_the_cache_s_life_asks_github_no_more(
    monkeypatch: pytest.MonkeyPatch, fake_gh: FakeGh, stack: ExitStack
) -> None:
    # Arrange
    _install_distribution_at(monkeypatch, "1.2.3")
    _log_in_gh_listing(fake_gh, monkeypatch, "v1.2.4")
    client = build_client(stack)

    # Act
    body = _read_version_after_lookup(client)

    # Assert
    assert _find_newer(body) == ("1.2.4", "v1.2.4"), body
    assert fake_gh.run_count() == 1


def test_without_the_gh_cli_a_public_repository_s_release_is_found(
    monkeypatch: pytest.MonkeyPatch, github_rest: GitHubRest, stack: ExitStack
) -> None:
    # Arrange
    _install_distribution_at(monkeypatch, "1.2.3")
    _list_releases(github_rest, "v1.2.4")
    client = build_client(stack)

    # Act
    body = _read_version_after_lookup(client)

    # Assert
    assert _find_newer(body) == ("1.2.4", "v1.2.4"), body


def test_a_gh_cli_that_is_not_logged_in_gives_way_to_the_rest_api(
    monkeypatch: pytest.MonkeyPatch, fake_gh: FakeGh, github_rest: GitHubRest, stack: ExitStack
) -> None:
    # Arrange
    _install_distribution_at(monkeypatch, "1.2.3")
    fake_gh.install(
        'print(\'{"message": "Requires authentication"}\')\n'
        "sys.stderr.write('gh: Requires authentication (HTTP 401)\\n')\n"
        "sys.exit(4)",
        monkeypatch,
    )
    _list_releases(github_rest, "v1.2.4")
    client = build_client(stack)

    # Act
    body = _read_version_after_lookup(client)

    # Assert
    assert _find_newer(body) == ("1.2.4", "v1.2.4"), body


def test_without_the_gh_cli_a_private_repository_gives_nothing_and_one_log_line(
    monkeypatch: pytest.MonkeyPatch,
    github_rest: GitHubRest,
    update_warnings: pytest.LogCaptureFixture,
    stack: ExitStack,
) -> None:
    # Arrange
    _install_distribution_at(monkeypatch, "1.2.3")
    github_rest.status = 404
    github_rest.body = b'{"message": "Not Found"}'
    client = build_client(stack)

    # Act
    body = _read_version_after_lookup(client)

    # Assert
    assert body["newer_release"] is None, body
    assert _count_logged(update_warnings) == 1


def test_an_unreachable_github_gives_nothing_and_one_log_line(
    monkeypatch: pytest.MonkeyPatch, update_warnings: pytest.LogCaptureFixture, stack: ExitStack
) -> None:
    # Arrange
    _install_distribution_at(monkeypatch, "1.2.3")
    _make_github_unreachable(monkeypatch)
    client = build_client(stack)

    # Act
    body = _read_version_after_lookup(client)

    # Assert
    assert body["newer_release"] is None, body
    assert _count_logged(update_warnings) == 1


def test_a_github_that_answers_something_other_than_http_is_logged_once_not_on_every_retry(
    monkeypatch: pytest.MonkeyPatch,
    release_clock: ReleaseClock,
    update_warnings: pytest.LogCaptureFixture,
    stack: ExitStack,
) -> None:
    # Arrange
    _install_distribution_at(monkeypatch, "1.2.3")
    server = socket.socket()
    stack.callback(server.close)
    server.bind(("127.0.0.1", 0))
    server.listen()

    def answer() -> None:
        while True:
            try:
                connection, _ = server.accept()
            except OSError:
                return
            with connection:
                connection.recv(4096)
                connection.sendall(b"garbage not http\r\n\r\n")

    threading.Thread(target=answer, daemon=True).start()
    monkeypatch.setattr(
        update_check, "RELEASES_URL", f"http://127.0.0.1:{server.getsockname()[1]}/"
    )
    client = build_client(stack)
    _read_version_after_lookup(client)
    release_clock.elapsed += 24 * 60 * 60

    # Act
    body = _read_version_after_lookup(client)

    # Assert
    assert body["newer_release"] is None, body
    assert _count_logged(update_warnings) == 1


def test_a_lookup_that_keeps_failing_is_logged_once_not_on_every_retry(
    monkeypatch: pytest.MonkeyPatch,
    release_clock: ReleaseClock,
    update_warnings: pytest.LogCaptureFixture,
    stack: ExitStack,
) -> None:
    # Arrange
    _install_distribution_at(monkeypatch, "1.2.3")
    _make_github_unreachable(monkeypatch)
    client = build_client(stack)
    _read_version_after_lookup(client)
    release_clock.elapsed += 24 * 60 * 60

    # Act
    body = _read_version_after_lookup(client)

    # Assert
    assert body["newer_release"] is None, body
    assert _count_logged(update_warnings) == 1


def test_a_lookup_that_recovers_is_found_after_the_cache_goes_stale(
    monkeypatch: pytest.MonkeyPatch,
    github_rest: GitHubRest,
    release_clock: ReleaseClock,
    stack: ExitStack,
) -> None:
    # Arrange
    _install_distribution_at(monkeypatch, "1.2.3")
    rest_url = update_check.RELEASES_URL
    _make_github_unreachable(monkeypatch)
    client = build_client(stack)
    _read_version_after_lookup(client)
    monkeypatch.setattr(update_check, "RELEASES_URL", rest_url)
    _list_releases(github_rest, "v1.2.4")
    release_clock.elapsed += 24 * 60 * 60

    # Act
    body = _read_version_after_lookup(client)

    # Assert
    assert _find_newer(body) == ("1.2.4", "v1.2.4"), body


def test_a_first_read_is_answered_before_the_lookup_finishes(
    monkeypatch: pytest.MonkeyPatch, github_rest: GitHubRest, stack: ExitStack
) -> None:
    # Arrange
    _install_distribution_at(monkeypatch, "1.2.3")
    _list_releases(github_rest, "v1.2.4")
    github_rest.answer_allowed.clear()
    client = build_client(stack)

    # Act
    first = _read_version(client)
    answered_by_then = list(github_rest.answers)
    github_rest.answer_allowed.set()
    later = _read_version_after_lookup(client)

    # Assert
    assert first["newer_release"] is None, first
    assert answered_by_then == []
    assert _find_newer(later) == ("1.2.4", "v1.2.4"), later


def test_reads_during_a_lookup_start_no_second_one(
    monkeypatch: pytest.MonkeyPatch, github_rest: GitHubRest, stack: ExitStack
) -> None:
    # Arrange
    _install_distribution_at(monkeypatch, "1.2.3")
    _list_releases(github_rest, "v1.2.4")
    github_rest.answer_allowed.clear()
    client = build_client(stack)

    # Act
    _read_version(client)
    _read_version(client)
    github_rest.answer_allowed.set()
    _read_version_after_lookup(client)

    # Assert
    assert len(github_rest.requests) == 1, github_rest.requests


def test_a_config_that_switches_the_check_off_never_asks_github(
    monkeypatch: pytest.MonkeyPatch,
    fake_gh: FakeGh,
    github_rest: GitHubRest,
    default_storage: dict[str, object],
    stack: ExitStack,
) -> None:
    # Arrange
    _install_distribution_at(monkeypatch, "1.2.3")
    _log_in_gh_listing(fake_gh, monkeypatch, "v1.2.4")
    _list_releases(github_rest, "v1.2.4")
    _set_check_releases(monkeypatch, default_storage, False)
    client = build_client(stack)

    # Act
    body = _read_version_after_lookup(client)

    # Assert
    assert body["newer_release"] is None, body
    assert fake_gh.run_count() == 0
    assert github_rest.requests == []


@pytest.mark.parametrize(
    ("configured", "variable", "newer"),
    [(True, "false", None), (False, "true", ("1.2.4", "v1.2.4"))],
    ids=["switches-off", "switches-on"],
)
def test_the_environment_variable_switches_the_check_over_the_config(
    monkeypatch: pytest.MonkeyPatch,
    fake_gh: FakeGh,
    default_storage: dict[str, object],
    stack: ExitStack,
    configured: bool,
    variable: str,
    newer: tuple[str, str] | None,
) -> None:
    # Arrange
    _install_distribution_at(monkeypatch, "1.2.3")
    _log_in_gh_listing(fake_gh, monkeypatch, "v1.2.4")
    _set_check_releases(monkeypatch, default_storage, configured)
    monkeypatch.setenv("TZ_PS_CONDUCTOR_CHECK_RELEASES", variable)
    clear_dependencies()
    client = build_client(stack)

    # Act
    body = _read_version_after_lookup(client)

    # Assert
    assert _find_newer(body) == newer, body
    if newer is None:
        assert fake_gh.run_count() == 0
