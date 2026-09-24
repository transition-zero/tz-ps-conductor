from __future__ import annotations

import pytest
from fastapi import Request
from tz_ps_http.correlation import CORRELATION_ID, get_correlation_id


def _request(state: dict[str, object] | None = None) -> Request:
    scope: dict[str, object] = {"type": "http", "headers": []}
    if state is not None:
        scope["state"] = state
    return Request(scope)


def test_the_id_the_middleware_stamped_is_returned() -> None:
    assert get_correlation_id(_request({CORRELATION_ID: "abc"})) == "abc"


def test_a_request_the_middleware_did_not_reach_is_a_programming_error() -> None:
    """Minting one here would put a different id on the wire from the one in the log."""
    with pytest.raises(LookupError):
        get_correlation_id(_request())
