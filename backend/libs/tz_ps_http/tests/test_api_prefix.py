from __future__ import annotations

from collections.abc import Callable
from unittest.mock import MagicMock

from fastapi.testclient import TestClient
from tz_ps_runner import Runner


def test_the_api_is_served_under_the_api_prefix_only(
    make_client: Callable[[Runner], TestClient],
) -> None:
    client = make_client(MagicMock(spec=Runner))

    unprefixed = client.get("/projects")
    prefixed = client.get("/api/projects")

    assert unprefixed.status_code == 404
    assert prefixed.status_code == 200
