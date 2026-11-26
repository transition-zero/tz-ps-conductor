from __future__ import annotations

from typing import Final

from pydantic import BaseModel, ConfigDict
from tz_ps_workflow._step_previews import build_step_preview

_VALUE_COUNT: Final = 20

_PREVIEW_ROWS: Final = 10


class _Report(BaseModel):
    model_config = ConfigDict(frozen=True)

    score: float
    values: list[float]


def _build_report() -> _Report:
    return _Report(score=float("nan"), values=[float(index) for index in range(_VALUE_COUNT)])


def test_a_model_at_the_top_spells_a_number_that_is_not_finite_and_cuts_its_list() -> None:
    preview = build_step_preview("report", _build_report())

    assert preview.is_cut is True
    assert preview.value == {
        "score": "NaN",
        "values": [float(index) for index in range(_PREVIEW_ROWS)],
    }


def test_a_model_inside_a_list_is_cut_as_one_at_the_top_is() -> None:
    """No step can declare ``list[_Report]`` as its output, because a collection holds plain
    values alone, so a step that answers one disagrees with its own annotation."""
    preview = build_step_preview("report", [_build_report()])

    assert preview.is_cut is True
    assert preview.value == [
        {"score": "NaN", "values": [float(index) for index in range(_PREVIEW_ROWS)]}
    ]


def test_a_model_inside_a_dict_is_cut_as_one_at_the_top_is() -> None:
    preview = build_step_preview("report", {"first": _build_report()})

    assert preview.is_cut is True
    assert preview.value == {
        "first": {"score": "NaN", "values": [float(index) for index in range(_PREVIEW_ROWS)]}
    }
