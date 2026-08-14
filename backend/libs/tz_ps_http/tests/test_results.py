from __future__ import annotations

import pytest
from tz_ps_http.results import outputs_of
from tz_ps_models import NetworkModel


def test_a_network_on_an_unregistered_framework_reports_no_outputs(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr("tz_ps_models.framework._frameworks", {})
    network = NetworkModel(name="baseline", framework_name="nobody-registered")
    assert outputs_of(network) == {}
