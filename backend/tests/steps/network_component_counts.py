from __future__ import annotations

import pytest
from pytest_bdd import when
from tz_ps_models import NetworkModel


@when("building a network model is refused from here on")
def _(monkeypatch: pytest.MonkeyPatch) -> None:
    def _refuse(*args: object, **kwargs: object) -> NetworkModel:
        raise AssertionError("a network read must build no model")

    monkeypatch.setattr(NetworkModel, "model_validate", _refuse)
