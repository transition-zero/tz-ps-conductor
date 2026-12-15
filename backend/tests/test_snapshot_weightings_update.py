from __future__ import annotations

from typing import Any

import pytest
import tz_ps_pypsa
from tz_ps_datawarehouse import VersionConflictError
from tz_ps_datawarehouse.adapters.outbound._series_codec import StoredSeries
from tz_ps_datawarehouse.adapters.outbound.git_document_store import _git
from tz_ps_models.errors import InvalidSnapshotWeightingsError
from tz_ps_testing.held_statements import set_duckdb_refusal_outside_held_statements

from tz_ps_conductor import Network, Project

_FOUR = [f"2030-01-01T0{hour}:00:00" for hour in range(4)]
_SIX = [f"2030-01-01T0{hour}:00:00" for hour in range(6)]


def _build_network() -> Network:
    network = Network("baseline", tz_ps_pypsa.FRAMEWORK_NAME)
    network.timesteps = _FOUR
    network.add_component("Bus", "electricity")
    network.snapshot_weightings = {"objective": [3.0] * len(_FOUR)}
    return network


def test_a_stale_version_conflicts_before_the_weightings_are_checked() -> None:
    # Arrange
    project = Project.create("acme")
    stale = project.save_network(_build_network(), title="create").version_id
    project.update_snapshot_weightings("baseline", {"objective": [2.0] * len(_FOUR)}, title="weigh")

    # Act
    with pytest.raises(VersionConflictError):
        project.update_snapshot_weightings(
            "baseline", {"objective": [-1.0]}, title="weigh", expected_version_id=stale
        )


def test_the_weightings_already_held_answer_the_current_version_when_stale() -> None:
    # Arrange
    project = Project.create("acme")
    stale = project.save_network(_build_network(), title="create").version_id
    network = project.get_network("baseline")
    network.description = "changed elsewhere"
    current = project.save_network(network, title="describe")

    # Act
    answered = project.update_snapshot_weightings(
        "baseline",
        {"objective": [3.0] * len(_FOUR), "stores": [1.0] * len(_FOUR)},
        title="weigh",
        expected_version_id=stale,
    )

    # Assert
    assert answered == current
    assert len(project.list_versions("baseline")) == 2


@pytest.mark.parametrize(
    "weightings",
    [
        {"objective": [3.0] * len(_FOUR), "hours": [1.0] * len(_FOUR)},
        {"objective": [3.0] * len(_FOUR), "stores": [1.0] * len(_SIX)},
    ],
    ids=["a name not declared", "a count that is not the snapshot count"],
)
def test_a_refused_weighting_is_never_the_weightings_already_held(
    weightings: dict[str, list[float]],
) -> None:
    # Arrange
    project = Project.create("acme")
    project.save_network(_build_network(), title="create")

    # Act
    with pytest.raises(InvalidSnapshotWeightingsError):
        project.update_snapshot_weightings("baseline", weightings, title="weigh")


def test_a_project_save_refuses_weightings_whose_count_is_not_the_snapshot_count() -> None:
    # Arrange
    project = Project.create("acme")
    network = _build_network()
    network.model.timesteps = tuple(_SIX)

    # Act
    with pytest.raises(InvalidSnapshotWeightingsError, match="4 values for 6 snapshots"):
        project.save_network(network, title="create")

    # Assert
    assert not project.has_network("baseline")


@pytest.mark.parametrize(
    "weightings",
    [{"objective": ["x", 1.0, 1.0, 1.0]}, {"objective": None}],
    ids=["a value that is not a number", "a weighting that is not a sequence"],
)
def test_a_weighting_that_is_not_numbers_is_refused_as_invalid_weightings(
    weightings: dict[str, Any],
) -> None:
    # Arrange
    project = Project.create("acme")
    project.save_network(_build_network(), title="create")

    # Act
    with pytest.raises(InvalidSnapshotWeightingsError):
        project.update_snapshot_weightings("baseline", weightings, title="weigh")

    # Assert
    assert len(project.list_versions("baseline")) == 1


def _refuse(*args: object, **kwargs: object) -> Any:
    raise AssertionError("a snapshot weightings update read or wrote a series")


def test_an_update_reads_and_writes_no_series(monkeypatch: pytest.MonkeyPatch) -> None:
    # Arrange
    # 600 snapshots is past the 512 values a stored version keeps in its document, so the
    # series sits in parquet.
    timesteps = [f"t{index}" for index in range(600)]
    project = Project.create("acme")
    network = Network("baseline", tz_ps_pypsa.FRAMEWORK_NAME)
    network.timesteps = timesteps
    network.add_component("Bus", "electricity")
    network.add_component("Load", "demand", bus="electricity", p_set=[1.0] * len(timesteps))
    project.save_network(network, title="create")

    # Act
    with monkeypatch.context() as refusing:
        set_duckdb_refusal_outside_held_statements(refusing, _refuse)
        refusing.setattr(StoredSeries, "read", _refuse)
        refusing.setattr(StoredSeries, "write", _refuse)
        refusing.setattr(_git, "extract_series", _refuse)
        project.update_snapshot_weightings(
            "baseline", {"objective": [3.0] * len(timesteps)}, title="weigh"
        )

    # Assert
    assert project.get_network("baseline").snapshot_weightings["objective"] == (3.0,) * 600
