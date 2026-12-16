from __future__ import annotations

import asyncio

import pytest
from starlette.requests import Request
from starlette.responses import PlainTextResponse, Response
from starlette.types import Message, Receive, Scope, Send
from tz_ps_http.config import HttpServerConfig
from tz_ps_http.cross_site import (
    CrossSiteMiddleware,
    CrossSitePolicy,
    Refusal,
    RefusalKind,
    build_cross_site_policy,
)

_LOOPBACK = build_cross_site_policy(
    HttpServerConfig(host="127.0.0.1", allowed_origins=["https://example.github.io"])
)
_HOST = ("host", "127.0.0.1:8080")


def _find_refusal(
    method: str, *headers: tuple[str, str], policy: CrossSitePolicy | None = _LOOPBACK
) -> RefusalKind | None:
    assert policy is not None
    encoded = [(name.encode(), value.encode()) for name, value in headers]
    refusal = policy.find_refusal(method, encoded)
    return None if refusal is None else refusal.kind


@pytest.mark.parametrize(
    "host",
    ["127.0.0.1", "127.0.0.1:8080", "localhost:5173", "LOCALHOST", "[::1]", "[::1]:8080"],
)
def test_a_loopback_host_on_any_port_is_answered(host: str) -> None:
    assert _find_refusal("GET", ("host", host)) is None


@pytest.mark.parametrize(
    "host",
    [
        "evil.example",
        "localhost.evil.example",
        "127.0.0.1.evil.example",
        "127.0.0.2",
        "::1",
        "[::1",
        "[localhost]",
        "[::1]8080",
        "localhost:",
        "localhost:80a",
        "localhost:８０",
        "",
    ],
)
def test_any_other_host_is_misdirected(host: str) -> None:
    assert _find_refusal("GET", ("host", host)) is RefusalKind.MISDIRECTED


def test_a_request_with_no_host_or_two_is_misdirected() -> None:
    assert _find_refusal("GET") is RefusalKind.MISDIRECTED
    assert _find_refusal("GET", _HOST, ("host", "127.0.0.1")) is RefusalKind.MISDIRECTED


def test_a_forwarded_host_is_not_read() -> None:
    assert (
        _find_refusal("GET", ("host", "evil.example"), ("x-forwarded-host", "127.0.0.1"))
        is RefusalKind.MISDIRECTED
    )


@pytest.mark.parametrize("method", ["GET", "HEAD", "OPTIONS"])
def test_a_read_skips_the_origin_check(method: str) -> None:
    assert _find_refusal(method, _HOST, ("origin", "https://evil.example")) is None


@pytest.mark.parametrize(
    "origin",
    [
        "http://127.0.0.1:8080",
        "http://localhost:5173",
        "http://[::1]:4173",
        "https://localhost",
        "https://example.github.io",
        "https://example.github.io:443",
    ],
)
def test_a_write_from_a_trusted_origin_is_taken(origin: str) -> None:
    assert _find_refusal("POST", _HOST, ("origin", origin)) is None


@pytest.mark.parametrize(
    "origin",
    [
        "https://evil.example",
        "null",
        "http://localhost.evil.example",
        "http://127.0.0.1.evil.example",
        "http://127.0.0.2",
        "http://example.github.io",
        "https://example.github.io:8443",
        "ftp://localhost",
        "http://evil.example@localhost",
        "http://localhost/",
        "http://localhost?",
        "http://localhost:99999",
        " http://localhost",
        "",
    ],
)
@pytest.mark.parametrize("method", ["POST", "PUT", "PATCH", "DELETE"])
def test_a_write_from_any_other_origin_is_cross_site(method: str, origin: str) -> None:
    assert _find_refusal(method, _HOST, ("origin", origin)) is RefusalKind.CROSS_SITE


def test_a_write_with_two_origins_is_cross_site_even_when_one_is_trusted() -> None:
    assert (
        _find_refusal(
            "POST", _HOST, ("origin", "http://localhost:5173"), ("origin", "https://evil.example")
        )
        is RefusalKind.CROSS_SITE
    )


def test_a_write_with_no_origin_is_cross_site_only_when_fetch_metadata_says_so() -> None:
    assert _find_refusal("POST", _HOST) is None
    assert _find_refusal("POST", _HOST, ("sec-fetch-site", "same-origin")) is None
    assert _find_refusal("POST", _HOST, ("sec-fetch-site", "cross-site")) is (
        RefusalKind.CROSS_SITE
    )


def test_a_trusted_origin_wins_over_cross_site_fetch_metadata() -> None:
    assert (
        _find_refusal(
            "POST", _HOST, ("origin", "http://localhost:5173"), ("sec-fetch-site", "cross-site")
        )
        is None
    )


@pytest.mark.parametrize("host", ["127.0.0.1", "localhost", "LocalHost", "::1", "[::1]"])
def test_a_loopback_bind_is_checked(host: str) -> None:
    policy = build_cross_site_policy(HttpServerConfig(host=host))

    assert policy is not None
    assert policy.trusts_loopback


def test_another_bind_with_no_allowed_hosts_is_not_checked() -> None:
    assert build_cross_site_policy(HttpServerConfig(host="0.0.0.0")) is None


def test_another_bind_with_allowed_hosts_checks_both_and_trusts_only_the_listed_origins() -> None:
    # Arrange
    policy = build_cross_site_policy(
        HttpServerConfig(
            host="0.0.0.0",
            allowed_hosts=["Conductor.Example.com"],
            allowed_origins=["https://conductor.example.com"],
        )
    )
    host = ("host", "conductor.example.com")

    # Act
    answered = _find_refusal("GET", host, policy=policy)
    loopback = _find_refusal("GET", _HOST, policy=policy)
    own_page = _find_refusal(
        "POST", host, ("origin", "https://conductor.example.com"), policy=policy
    )
    loopback_page = _find_refusal("POST", host, ("origin", "http://localhost:5173"), policy=policy)

    # Assert
    assert (answered, loopback, own_page, loopback_page) == (
        None,
        RefusalKind.MISDIRECTED,
        None,
        RefusalKind.CROSS_SITE,
    )


def test_a_loopback_bind_answers_only_the_loopback_names_whatever_allowed_hosts_says() -> None:
    policy = build_cross_site_policy(
        HttpServerConfig(host="127.0.0.1", allowed_hosts=["conductor.local"])
    )

    assert (
        _find_refusal("GET", ("host", "conductor.local:8080"), policy=policy)
        is RefusalKind.MISDIRECTED
    )
    assert _find_refusal("GET", _HOST, policy=policy) is None


def test_a_refused_request_reaches_neither_the_app_nor_its_body() -> None:
    # Arrange
    assert _LOOPBACK is not None
    reached: list[str] = []
    sent: list[Message] = []

    async def app(scope: Scope, receive: Receive, send: Send) -> None:
        reached.append("app")

    async def receive() -> Message:
        reached.append("body")
        return {"type": "http.request", "body": b"", "more_body": False}

    async def send(message: Message) -> None:
        sent.append(message)

    def refuse(request: Request, refusal: Refusal) -> Response:
        return PlainTextResponse(refusal.detail, status_code=403)

    middleware = CrossSiteMiddleware(app, policy=_LOOPBACK, refuse=refuse)
    scope: Scope = {
        "type": "http",
        "method": "POST",
        "path": "/api/projects",
        "headers": [(b"host", b"127.0.0.1"), (b"origin", b"https://evil.example")],
    }

    # Act
    asyncio.run(middleware(scope, receive, send))

    # Assert
    assert reached == []
    assert sent[0]["status"] == 403
