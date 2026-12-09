from __future__ import annotations

import pytest
from pydantic import BaseModel, ValidationError
from tz_ps_models.validation_summary import build_validation_summary


class _Row(BaseModel):
    count: int
    label: str


def _refuse(**values: object) -> ValidationError:
    with pytest.raises(ValidationError) as refused:
        _Row(**values)  # type: ignore[arg-type]
    return refused.value


def test_the_summary_gives_each_problem_its_location_and_its_message() -> None:
    refused = _refuse(count="lots", label=5)

    summary = build_validation_summary(refused)

    assert summary.startswith("count: Input should be a valid integer")
    assert "label: Input should be a valid string" in summary


def test_the_summary_leaves_out_the_url_and_the_input_the_refusal_s_own_text_holds() -> None:
    refused = _refuse(count="lots", label="a")

    summary = build_validation_summary(refused)

    assert "errors.pydantic.dev" in str(refused)
    assert "lots" in str(refused)
    assert "errors.pydantic.dev" not in summary
    assert "lots" not in summary


def test_the_summary_counts_the_problems_it_leaves_out() -> None:
    class _WideRow(BaseModel):
        a: int
        b: int
        c: int
        d: int
        e: int
        f: int
        g: int

    with pytest.raises(ValidationError) as refused:
        _WideRow()  # type: ignore[call-arg]

    summary = build_validation_summary(refused.value)

    assert summary.count("Field required") == 5
    assert summary.endswith("; and 2 more")
