from __future__ import annotations

from collections.abc import Sequence
from contextlib import ExitStack

import pytest
from httpx import Response

from tests.support.api_client import build_client

_ALLOW_ORIGIN = "access-control-allow-origin"
_PAGE = "https://example.github.io"


def _list_projects_from(origin: str, allowed_origins: Sequence[str]) -> Response:
    with ExitStack() as stack:
        client = build_client(stack, allowed_origins=allowed_origins)
        response: Response = client.get("/api/projects", headers={"Origin": origin})
    assert response.status_code == 200, response.text
    assert response.headers["content-type"].startswith("application/json")
    return response


@pytest.mark.parametrize(
    ("origin", "allowed_origins"),
    [(_PAGE, ()), ("https://elsewhere.example", (_PAGE,))],
    ids=["server-lists-no-origin", "origin-not-listed"],
)
def test_an_origin_the_server_does_not_list_is_granted_nothing(
    origin: str, allowed_origins: Sequence[str]
) -> None:
    # Act
    response = _list_projects_from(origin, allowed_origins)

    # Assert
    assert _ALLOW_ORIGIN not in response.headers, response.headers


def test_a_listed_origin_is_granted() -> None:
    # Act
    response = _list_projects_from(_PAGE, (_PAGE,))

    # Assert
    assert response.headers[_ALLOW_ORIGIN] == _PAGE


def test_a_listed_origin_may_preflight_a_post_carrying_an_idempotency_key() -> None:
    # Act
    with ExitStack() as stack:
        client = build_client(stack, allowed_origins=[_PAGE])
        response: Response = client.options(
            "/api/projects",
            headers={
                "Origin": _PAGE,
                "Access-Control-Request-Method": "POST",
                "Access-Control-Request-Headers": "content-type, idempotency-key",
            },
        )

    # Assert
    assert response.status_code == 200, response.text
    assert response.headers[_ALLOW_ORIGIN] == _PAGE
    assert "POST" in response.headers["access-control-allow-methods"]
    assert "idempotency-key" in response.headers["access-control-allow-headers"].lower()
