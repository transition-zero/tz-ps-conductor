from __future__ import annotations

import tz_ps_pypsa

from tz_ps_composer import Network


def test_a_resolution_sent_with_the_held_timesteps_respelled_keeps_the_labels_and_weightings() -> (
    None
):
    # Arrange
    network = Network("baseline", tz_ps_pypsa.FRAMEWORK_NAME)
    network.timesteps = ["2030-01-01 00:00:00", "2030-01-01 01:00:00"]
    network.snapshot_weightings = {"objective": [2.0, 3.0]}

    # Act
    network.set_time_axis(["2030-01-01T00:00", "2030-01-01T01:00"], resolution="PT1H")

    # Assert
    assert network.timesteps == ("2030-01-01 00:00:00", "2030-01-01 01:00:00")
    assert network.snapshot_weightings["objective"] == (2.0, 3.0)
    assert network.resolution == "PT1H"
