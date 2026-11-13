from unittest.mock import MagicMock

import numpy as np
from tz_ps_models import SeriesIdentity

from tz_ps_composer.derived_value_results import VersionValues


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
        snapshot_weightings={"generators": (3.0, 1.0)},
    )

    # Act
    generators = values.build_snapshot_weighting("generators")
    objective = values.build_snapshot_weighting("objective")

    # Assert
    assert (generators.tolist(), objective.tolist()) == ([3.0, 1.0], [1.0, 1.0])


def test_the_timestep_weights_stay_1_on_a_weighted_version() -> None:
    # Arrange
    values = VersionValues(
        MagicMock(),
        timestep_count=2,
        read_series=MagicMock(),
        read_run_values=MagicMock(),
        snapshot_weightings={"generators": (3.0, 3.0), "objective": (3.0, 3.0)},
    )

    # Act
    weights = values.timestep_weights

    # Assert
    assert weights.tolist() == [1.0, 1.0]
