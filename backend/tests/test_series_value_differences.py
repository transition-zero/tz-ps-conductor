from __future__ import annotations

import json
from dataclasses import replace
from datetime import UTC, datetime
from typing import Any

import pytest
import tz_ps_pypsa
from tz_ps_models import VersionId

from tz_ps_conductor import Network, Project, SeriesTimestepsMismatchError, VersionNotFoundError
from tz_ps_conductor.dependencies import ENV_VAR, get_warehouse
from tz_ps_conductor.series_patch import SeriesItem

_TIMESTEP_COUNTS = (4, 600)
"""600 is past the 512 values a stored version keeps in its document, so those series sit
in parquet, and 4 keeps them in the document."""
_ANOTHER_NETWORK = datetime(2000, 1, 1, tzinfo=UTC)


@pytest.fixture(params=_TIMESTEP_COUNTS)
def count(request: pytest.FixtureRequest) -> int:
    held: int = request.param
    return held


@pytest.fixture
def project(
    count: int, default_storage: dict[str, object], monkeypatch: pytest.MonkeyPatch
) -> Project:
    monkeypatch.setenv(
        ENV_VAR, json.dumps({"storage": {**default_storage, "max_inline_series_length": 512}})
    )
    built = Network(name="baseline", framework=tz_ps_pypsa.FRAMEWORK_NAME)
    built.timesteps = [f"t{index}" for index in range(count)]
    built.add_component("Bus", "zone_1")
    built.add_component("Generator", "gas", bus="zone_1", p_max_pu=[0.5] * count)
    built.add_component("Generator", "wind", bus="zone_1", p_max_pu=[0.25] * count)
    built.add_component("Load", "demand", bus="zone_1", p_set=[10.0] * count)
    owner = Project.create("acme")
    owner.save_network(built, title="create network")
    if not default_storage:  # The Git warehouse stores inline and parquet series.
        key = owner.get_network_record("baseline").key
        document = get_warehouse().networks.get_document(key).document
        forms = [row["form"] for row in document["parameters"] if row["attribute"] == "p_max_pu"]
        assert forms == ["inline" if count == 4 else "parquet"] * 2
    return owner


def _write(project: Project, patch: dict[str, Any]) -> VersionId:
    before = project.get_network_record("baseline").version.version_id
    project.write_series("baseline", patch, title="update series")
    return before


def test_a_series_whose_values_changed_answers_where_and_by_how_much(
    project: Project, count: int
) -> None:
    # Arrange
    changed = [0.5, 0.75, 0.5, 1.0, *([0.5] * (count - 4))]
    before = _write(project, {"generators": {"p_max_pu": {"gas": changed}}})
    after = project.get_network_record("baseline").version.version_id

    # Act
    (difference,) = project.read_series_value_differences(
        project.compare_versions("baseline", before, after)
    )

    # Assert
    assert difference.item == SeriesItem("generators", "p_max_pu", "gas")
    assert (difference.changed_count, difference.first_changed_index) == (2, 1)
    assert difference.last_changed_index == 3
    assert difference.max_absolute_difference == pytest.approx(0.5)
    assert difference.mean_difference == pytest.approx(0.75 / count)


def test_the_selection_keeps_the_series_of_other_types_out_of_the_comparison(
    project: Project, count: int
) -> None:
    # Arrange
    before = _write(
        project,
        {
            "generators": {"p_max_pu": {"gas": [0.1] * count, "wind": [0.2] * count}},
            "loads": {"p_set": {"demand": [20.0] * count}},
        },
    )
    after = project.get_network_record("baseline").version.version_id

    # Act
    every = project.read_series_value_differences(
        project.compare_versions("baseline", before, after)
    )
    kept = project.read_series_value_differences(
        project.compare_versions("baseline", before, after),
        url_tokens=["generators"],
        component_names=["wind"],
    )

    # Assert
    assert [difference.item.component_name for difference in every] == ["gas", "wind", "demand"]
    assert [difference.item for difference in kept] == [
        SeriesItem("generators", "p_max_pu", "wind")
    ]


def test_two_nan_at_one_timestep_are_the_same_value(project: Project, count: int) -> None:
    # Arrange
    with_nan = ["NaN", *([0.5] * (count - 1))]
    _write(project, {"generators": {"p_max_pu": {"gas": with_nan}}})
    before = _write(project, {"generators": {"p_max_pu": {"wind": [0.3] * count}}})
    after = project.get_network_record("baseline").version.version_id

    # Act
    differences = project.read_series_value_differences(
        project.compare_versions("baseline", before, after)
    )

    # Assert
    assert [difference.item.component_name for difference in differences] == ["wind"]


def test_a_value_that_becomes_nan_is_a_change_with_no_finite_difference(
    project: Project, count: int
) -> None:
    # Arrange
    before = _write(project, {"generators": {"p_max_pu": {"gas": ["NaN"] * count}}})
    after = project.get_network_record("baseline").version.version_id

    # Act
    (difference,) = project.read_series_value_differences(
        project.compare_versions("baseline", before, after)
    )

    # Assert
    assert difference.changed_count == count
    assert difference.max_absolute_difference is None
    assert difference.mean_difference is None


def test_a_series_only_one_version_holds_is_no_difference_of_values(
    project: Project, count: int
) -> None:
    # Arrange
    before = _write(project, {"generators": {"p_max_pu": {"gas": None}}})
    after = project.get_network_record("baseline").version.version_id

    # Act
    differences = project.read_series_value_differences(
        project.compare_versions("baseline", before, after)
    )

    # Assert
    assert differences == ()


def test_a_network_created_again_since_the_comparison_is_refused(
    project: Project, count: int
) -> None:
    # Arrange
    before = _write(project, {"generators": {"p_max_pu": {"gas": [0.1] * count}}})
    after = project.get_network_record("baseline").version.version_id
    compared = project.compare_versions("baseline", before, after)
    created_again = replace(
        compared,
        from_record=compared.from_record.model_copy(update={"created_at": _ANOTHER_NETWORK}),
    )

    # Act, Assert
    with pytest.raises(VersionNotFoundError):
        project.read_series_value_differences(created_again)


def test_a_value_comparison_refuses_two_different_time_axes(project: Project) -> None:
    # Arrange
    before = project.get_network_record("baseline").version.version_id
    project.slice_timesteps("baseline", ["t1"], title="keep the second timestep")
    after = project.get_network_record("baseline").version.version_id
    comparison = project.compare_versions("baseline", before, after)

    # Act and assert
    with pytest.raises(SeriesTimestepsMismatchError):
        project.read_series_value_differences(comparison)
