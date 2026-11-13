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


class _ReadsAsObjective:
    def __str__(self) -> str:
        return "objective"


def _import_columns(
    labels: list[Any], values: list[float], caplog: pytest.LogCaptureFixture
) -> tuple[Any, list[NetworkFileWarning]]:
    network = _network({})
    network.snapshot_weightings = pd.DataFrame(
        [values] * len(_SNAPSHOTS), index=_SNAPSHOTS, columns=labels
    )
    with caplog.at_level("WARNING"):
        model = import_pypsa_network(network)
    warnings = [NetworkFileWarning.find_in_log_record(record) for record in caplog.records]
    return model, [warning for warning in warnings if warning is not None]


def test_a_second_weighting_of_the_same_name_is_left_out_and_the_first_kept(
    caplog: pytest.LogCaptureFixture,
) -> None:
    # Act
    model, warnings = _import_columns(["objective", "objective"], [3.0, 5.0], caplog)

    # Assert
    assert model.snapshot_weightings == {"objective": (3.0, 3.0, 3.0)}
    assert [(warning.location, warning.value_left_out) for warning in warnings] == [
        ("snapshot_weightings.objective", True)
    ]


def test_a_weighting_named_by_a_string_is_kept_over_one_whose_label_only_reads_as_it(
    caplog: pytest.LogCaptureFixture,
) -> None:
    # Act
    model, warnings = _import_columns([_ReadsAsObjective(), "objective"], [5.0, 3.0], caplog)

    # Assert
    assert model.snapshot_weightings == {"objective": (3.0, 3.0, 3.0)}
    assert [warning.location for warning in warnings] == ["snapshot_weightings.objective"]


@pytest.mark.parametrize("values", [["3", "x", "3"], [True, False, True]], ids=["text", "bool"])
def test_a_weighting_that_is_not_numbers_is_left_out_and_the_import_goes_on(
    values: list[Any], caplog: pytest.LogCaptureFixture
) -> None:
    # Act
    model, warnings = _import({"objective": values, "generators": [3.0, 3.0, 3.0]}, caplog)

    # Assert
    assert model.snapshot_weightings == {"generators": (3.0, 3.0, 3.0)}
    assert [(warning.location, warning.value_left_out) for warning in warnings] == [
        ("snapshot_weightings.objective", True)
    ]
    assert "each weighting must be a number" in warnings[0].message


def test_a_weighting_left_out_names_where_its_first_problem_is_and_counts_the_rest(
    caplog: pytest.LogCaptureFixture,
) -> None:
    # Arrange
    network = _network({})
    snapshots = pd.Index(["s0", "s1", "s2", "s3"])
    network.snapshots = snapshots
    network.snapshot_weightings = pd.DataFrame(
        {"objective": [3.0, -1.0, 3.0, float("nan")]}, index=snapshots
    )

    # Act
    with caplog.at_level("WARNING"):
        import_pypsa_network(network)
    warnings = [NetworkFileWarning.find_in_log_record(record) for record in caplog.records]

    # Assert
    [warning] = [warning for warning in warnings if warning is not None]
    assert "each weighting must be 0 or more at objective[1], and 1 more problem" in (
        warning.message
    )
