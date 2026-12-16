"""``contracts/fixtures/opening-time-windows.json`` is the table both languages answer. A
client works the same window out in ``frontend/src/components/chart/time.ts``, and a window
that differs by one snapshot asks a question whose stored answer nobody reads."""

from __future__ import annotations

import json
from typing import Any, cast

import pytest
from tz_ps_models.query_body import TimeWindow
from tz_ps_models.snapshot_windows import TimeBuckets, build_opening_time_window
from tz_ps_testing.paths import REPOSITORY

_CASES_PATH = REPOSITORY / "contracts" / "fixtures" / "opening-time-windows.json"


def _read_cases() -> list[dict[str, Any]]:
    return cast("list[dict[str, Any]]", json.loads(_CASES_PATH.read_text(encoding="utf-8")))


@pytest.mark.parametrize("case", _read_cases(), ids=lambda case: case["name"])
def test_the_window_matches_the_table_both_languages_answer(case: dict[str, Any]) -> None:
    # Act
    window = build_opening_time_window(case["labels"], TimeBuckets(case["buckets"]))

    # Assert
    assert window == (None if case["window"] is None else TimeWindow.model_validate(case["window"]))
