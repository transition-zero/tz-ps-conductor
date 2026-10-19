from __future__ import annotations

import json
import logging
import os
import socket
import threading
from collections.abc import Generator
from dataclasses import dataclass, field
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from typing import Any

import pytest
from pytest_bdd import given, parsers, then, when

from tests.steps.api_client import get
from tests.steps.api_lifecycle import LifecycleContext, _body, _client
from tz_ps_composer import update_check

_REPOSITORY_PAGE = "https://github.com/transition-zero/tz-ps-composer/releases/tag"


def _releases(tags: str) -> list[dict[str, Any]]:
    return [
        {
            "tag_name": tag,
            "draft": False,
            "prerelease": "-nightly." in tag,
            "html_url": f"{_REPOSITORY_PAGE}/{tag}",
        }
        for tag in (part.strip() for part in tags.split(","))
    ]


@dataclass
class GitHubRest:
    status: int = 200
    body: bytes = b"[]"
    requests: list[str] = field(default_factory=list)


@pytest.fixture
def github_rest(monkeypatch: pytest.MonkeyPatch) -> Generator[GitHubRest, None, None]:
    state = GitHubRest()

    class Handler(BaseHTTPRequestHandler):
        def do_GET(self) -> None:
            state.requests.append(self.path)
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
        executable = self.directory / "gh"
        executable.write_text(f"#!/bin/sh\necho run >> '{self.runs}'\n{script}\n", encoding="utf-8")
        executable.chmod(0o755)
        monkeypatch.setenv("PATH", f"{self.directory}{os.pathsep}{os.environ['PATH']}")
        monkeypatch.setattr(update_check, "GH_EXECUTABLE", "gh")

    def run_count(self) -> int:
        return len(self.runs.read_text().splitlines()) if self.runs.exists() else 0


@pytest.fixture
def fake_gh(tmp_path: Path) -> FakeGh:
    directory = tmp_path / "gh-bin"
    directory.mkdir()
    return FakeGh(directory, tmp_path / "gh-runs")


@given(parsers.parse('the GitHub CLI is logged in and lists the releases "{tags}"'))
def _(fake_gh: FakeGh, monkeypatch: pytest.MonkeyPatch, tags: str) -> None:
    listing = fake_gh.directory / "releases.json"
    listing.write_text(json.dumps(_releases(tags)), encoding="utf-8")
    fake_gh.install(
        'case "$1 $2" in\n'
        "  'api repos/transition-zero/tz-ps-composer/releases'*)"
        f" cat '{listing}';;\n"
        "  *) echo unexpected arguments >&2; exit 2;;\n"
        "esac",
        monkeypatch,
    )


@given("the GitHub CLI is not logged in")
def _(fake_gh: FakeGh, monkeypatch: pytest.MonkeyPatch) -> None:
    fake_gh.install(
        'echo \'{"message": "Requires authentication"}\'; '
        "echo 'gh: Requires authentication (HTTP 401)' >&2; exit 4",
        monkeypatch,
    )


@given(parsers.parse('GitHub\'s REST API lists the releases "{tags}"'))
def _(github_rest: GitHubRest, tags: str) -> None:
    github_rest.status = 200
    github_rest.body = json.dumps(_releases(tags)).encode()


@when(parsers.parse('GitHub comes back listing the releases "{tags}"'))
def _(github_rest: GitHubRest, tags: str) -> None:
    github_rest.status = 200
    github_rest.body = json.dumps(_releases(tags)).encode()


@given(parsers.parse("GitHub's REST API answers {status:d}"))
def _(github_rest: GitHubRest, status: int) -> None:
    github_rest.status = status
    github_rest.body = b'{"message": "Not Found"}'


@given("GitHub cannot be reached")
def _(monkeypatch: pytest.MonkeyPatch) -> None:
    with socket.socket() as closed:
        closed.bind(("127.0.0.1", 0))
        port = closed.getsockname()[1]
    monkeypatch.setattr(update_check, "RELEASES_URL", f"http://127.0.0.1:{port}/")


@given("the update check is logged at WARNING")
def _(caplog: pytest.LogCaptureFixture, request: pytest.FixtureRequest) -> None:
    # configure_logging stops its packages' records reaching the root logger, where
    # caplog listens, so the handler goes on the logger that writes the line.
    logger = logging.getLogger(update_check.__name__)
    level = logger.level
    logger.addHandler(caplog.handler)
    logger.setLevel(logging.WARNING)

    def restore() -> None:
        logger.removeHandler(caplog.handler)
        logger.setLevel(level)

    request.addfinalizer(restore)


@when("the version is read twice")
def _(lifecycle_context: LifecycleContext) -> None:
    get(_client(lifecycle_context), "/api/version")
    lifecycle_context.response = get(_client(lifecycle_context), "/api/version")


@when("a day passes")
def _(release_clock: ReleaseClock) -> None:
    release_clock.elapsed += 24 * 60 * 60


@then(parsers.parse('the newer release is version "{version}" tagged "{tag}"'))
def _(lifecycle_context: LifecycleContext, version: str, tag: str) -> None:
    newer = _body(lifecycle_context)["newer_release"]
    assert (newer["version"], newer["tag"]) == (version, tag)


@then(parsers.parse('its page is "{url}"'))
def _(lifecycle_context: LifecycleContext, url: str) -> None:
    assert _body(lifecycle_context)["newer_release"]["url"] == url


@then("there is no newer release")
def _(lifecycle_context: LifecycleContext) -> None:
    assert _body(lifecycle_context)["newer_release"] is None


@then(parsers.parse("the GitHub CLI has been run {count:d} times"))
def _(fake_gh: FakeGh, count: int) -> None:
    assert fake_gh.run_count() == count


@then(parsers.parse("the update check has logged {count:d} lines"))
def _(caplog: pytest.LogCaptureFixture, count: int) -> None:
    lines = [r for r in caplog.records if r.name == update_check.__name__]
    assert len(lines) == count, [r.getMessage() for r in lines]
