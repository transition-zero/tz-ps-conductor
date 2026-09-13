from __future__ import annotations

import pytest
from tz_ps_models.errors import UnknownAttributeError
from tz_ps_models.run_result import OBJECTIVE, RunAttribute, RunResult


def test_attribute_answers_the_value_the_run_produced() -> None:
    result = RunResult(attributes=(RunAttribute(name=OBJECTIVE, value=5000.0),))

    assert result.attribute(OBJECTIVE) == 5000.0


def test_attribute_raises_when_the_run_produced_none() -> None:
    result = RunResult()

    with pytest.raises(UnknownAttributeError, match="objective"):
        result.attribute(OBJECTIVE)
