from __future__ import annotations

from collections.abc import Generator
from types import SimpleNamespace
from typing import Any, cast

import pytest
from fastapi import status
from tz_ps_http.routes import _build_series_json_response, _validate_every_result_labels
from tz_ps_models import DimensionLabel, NetworkDimension
from tz_ps_models.errors import LabelRequiredError


class _StagedRead:
    def __init__(self, order: list[str] | None = None) -> None:
        self.is_discarded = False
        self._order = order if order is not None else []
        self.record = SimpleNamespace(
            dimensions=(
                NetworkDimension(
                    name="scenario",
                    labels=(DimensionLabel(key="low", name="Low"),),
                    data={"weight": (1.0,)},
                ),
            )
        )

    def discard(self) -> None:
        self.is_discarded = True
        self._order.append("the staging was discarded")


def _iterate_a_failing_body() -> Generator[bytes]:
    raise RuntimeError("the query could not run")
    yield b""


def _iterate_a_whole_body() -> Generator[bytes]:
    yield b"{}"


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
        cast(Any, read), _iterate_a_whole_body(), '"a-tag"', "*", cache_control="no-cache"
    )

    # Assert
    assert response.status_code == status.HTTP_304_NOT_MODIFIED
    assert read.is_discarded


def test_a_star_closes_the_body_before_it_discards_the_staging() -> None:
    """The body holds the staged parquet open over its first chunk, and Windows cannot
    remove an open file."""
    # Arrange
    order: list[str] = []
    read = _StagedRead(order)

    def _iterate_a_body() -> Generator[bytes]:
        try:
            yield b"{}"
        finally:
            order.append("the body was closed")

    # Act
    _build_series_json_response(
        cast(Any, read), _iterate_a_body(), '"a-tag"', "*", cache_control="no-cache"
    )

    # Assert
    assert order == ["the body was closed", "the staging was discarded"]


def test_a_read_of_every_result_that_names_no_label_discards_its_staging() -> None:
    # Arrange
    read = _StagedRead()

    # Act, Assert
    with pytest.raises(LabelRequiredError):
        _validate_every_result_labels(cast(Any, read), {})
    assert read.is_discarded


def test_a_read_of_every_result_that_names_a_label_keeps_its_staging() -> None:
    # Arrange
    read = _StagedRead()

    # Act
    _validate_every_result_labels(cast(Any, read), {"scenario": "low"})

    # Assert
    assert not read.is_discarded
