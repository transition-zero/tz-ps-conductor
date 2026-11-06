from __future__ import annotations

from types import SimpleNamespace
from typing import Any

import pandas as pd
import pytest
from tz_ps_models import NetworkFileWarning
from tz_ps_pypsa.statics import import_pypsa_network

_SNAPSHOTS = pd.Index(["s0", "s1", "s2"])


def _network(weightings: dict[str, list[float]]) -> SimpleNamespace:
    return SimpleNamespace(
        name="n",
        components=[],
        snapshots=_SNAPSHOTS,
        snapshot_weightings=pd.DataFrame(weightings, index=_SNAPSHOTS),
    )


def _import(weightings: dict[str, list[float]], caplog: pytest.LogCaptureFixture) -> Any:
    with caplog.at_level("WARNING"):
        model = import_pypsa_network(_network(weightings))
    warnings = [NetworkFileWarning.find_in_log_record(record) for record in caplog.records]
    return model, [warning for warning in warnings if warning is not None]


def test_a_weighting_with_a_negative_value_is_left_out_and_the_others_kept(
    caplog: pytest.LogCaptureFixture,
) -> None:
    # Act
    model, warnings = _import(
        {"objective": [3.0, -1.0, 3.0], "generators": [3.0, 3.0, 3.0]}, caplog
    )

    # Assert
    assert model.snapshot_weightings == {"generators": (3.0, 3.0, 3.0)}
    assert [(warning.location, warning.value_left_out) for warning in warnings] == [
        ("snapshot_weightings.objective", True)
    ]
    assert "each weighting must be 0 or more" in warnings[0].message


def test_a_weighting_that_is_not_a_finite_number_is_left_out(
    caplog: pytest.LogCaptureFixture,
) -> None:
    # Act
    model, warnings = _import({"stores": [3.0, float("nan"), 3.0]}, caplog)

    # Assert
    assert model.snapshot_weightings == {}
    assert [warning.location for warning in warnings] == ["snapshot_weightings.stores"]
