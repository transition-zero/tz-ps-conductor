import math
from collections.abc import Mapping
from unittest.mock import MagicMock

import numpy as np
import pytest
from tz_ps_expressions import VersionValues
from tz_ps_models import SeriesIdentity
from tz_ps_models.framework import ComponentModelFramework


def test_read_values_finds_a_series_stored_under_another_casing() -> None:
    # Arrange
    lookup = MagicMock()
    lookup.read_value.return_value = None
    stored = SeriesIdentity("generator", "wind", "p")
    values = VersionValues(
        lookup,
        timestep_count=2,
        read_series=lambda selection: {stored: np.array([3.0, 4.0])},
        read_run_values=MagicMock(),
        framework=ComponentModelFramework(),
    )

    # Act
    grid, is_held = values.read_values("Generator", "p", ["wind"], is_over_time=True)

    # Assert
    assert grid.tolist() == [[3.0, 4.0]]
    assert is_held.tolist() == [[True, True]]


def test_a_snapshot_weighting_is_the_version_s_and_1_for_a_name_it_does_not_declare() -> None:
    # Arrange
    values = VersionValues(
        MagicMock(),
        timestep_count=2,
        read_series=MagicMock(),
        read_run_values=MagicMock(),
        framework=ComponentModelFramework(),
        snapshot_weightings={"generators": (3.0, 1.0)},
    )

    # Act
    generators = values.build_snapshot_weighting("generators")
    objective = values.build_snapshot_weighting("objective")

    # Assert
    assert (generators.tolist(), objective.tolist()) == ([3.0, 1.0], [1.0, 1.0])


def _build_values(metadata: Mapping[str, object]) -> VersionValues:
    return VersionValues(
        MagicMock(),
        timestep_count=1,
        read_series=MagicMock(),
        read_run_values=MagicMock(),
        framework=ComponentModelFramework(),
        metadata=metadata,
    )


def test_the_objective_is_the_stored_objective_plus_the_stored_constant() -> None:
    # Act
    found = _build_values({"objective": 1500.0, "objective_constant": 200.0}).objective

    # Assert
    assert found == 1700.0


@pytest.mark.parametrize(
    ("metadata", "expected"),
    [
        ({"objective": "Infinity"}, math.inf),
        ({"objective": 1500.0, "objective_constant": "-Infinity"}, -math.inf),
        ({"objective": 1e308, "objective_constant": 1e308}, math.inf),
    ],
)
def test_an_objective_no_number_can_hold_stays_that_number(
    metadata: Mapping[str, object], expected: float
) -> None:
    # Act
    found = _build_values(metadata).objective

    # Assert
    assert found == expected


def test_an_objective_that_is_not_a_number_at_all_is_answered_as_none() -> None:
    # Act
    found = _build_values({"objective": "later"}).objective

    # Assert
    assert found is None
