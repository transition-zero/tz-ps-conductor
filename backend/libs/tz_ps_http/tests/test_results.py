from __future__ import annotations

from typing import Any

import pytest
from tz_ps_http.results import outputs_of
from tz_ps_models import RunResult


def test_a_result_on_an_unregistered_framework_reports_no_outputs(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr("tz_ps_models.framework._frameworks", {})

    assert outputs_of(RunResult(framework_name="nobody-registered")) == {}
