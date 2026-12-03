from __future__ import annotations

from collections.abc import Iterator
from typing import Any, cast

import pytest
from fastapi import status
from tz_ps_http.routes import _build_series_json_response


class _StagedRead:
    def __init__(self) -> None:
        self.is_discarded = False

    def discard(self) -> None:
        self.is_discarded = True


def _iterate_a_failing_body() -> Iterator[bytes]:
    raise RuntimeError("the query could not run")
    yield b""


def test_a_star_answers_the_failure_of_a_query_that_cannot_run() -> None:
    # Arrange
    read = _StagedRead()

    # Act, Assert
    with pytest.raises(RuntimeError, match="the query could not run"):
        _build_series_json_response(
            cast(Any, read), _iterate_a_failing_body(), '"a-tag"', "*", cache_control="no-cache"
        )


def test_a_star_answers_304_where_the_read_holds_a_body() -> None:
    # Arrange
    read = _StagedRead()

    # Act
    response = _build_series_json_response(
        cast(Any, read), iter([b"{}"]), '"a-tag"', "*", cache_control="no-cache"
    )

    # Assert
    assert response.status_code == status.HTTP_304_NOT_MODIFIED
    assert read.is_discarded
