from __future__ import annotations

import pytest
import tz_ps_pypsa
from tz_ps_datawarehouse import VersionConflictError, WarehouseKind
from tz_ps_models import CustomConstraint, InvalidConstraintsError

from tz_ps_conductor import Network, Project

_DAILY = CustomConstraint(name="daily", expression="sum(Generator.p, over=day) <= 1600")


def _save_network_that_skips_the_check(project: Project, timesteps: list[str]) -> None:
    """``save_network`` checks no constraint, so it can hold one its labels cannot give."""
    network = Network("baseline", tz_ps_pypsa.FRAMEWORK_NAME)
    network.timesteps = timesteps
    network.add_component("Bus", "electricity")
    network.add_component("Generator", "gas", bus="electricity", p_nom=100.0)
    network.constraints = [_DAILY]
    project.save_network(network, title="create")


def test_a_slice_refuses_a_network_whose_constraints_its_labels_cannot_give() -> None:
    # Arrange
    project = Project.create("acme")
    _save_network_that_skips_the_check(project, ["t0", "t1", "t2"])
    before = project.get_network_record("baseline").version.version_id

    # Act
    with pytest.raises(InvalidConstraintsError) as raised:
        project.slice_timesteps("baseline", ["t0", "t1"], title="slice")

    # Assert
    assert [problem.message for problem in raised.value.problems] == [
        "`over=day` needs a date for each timestep, and `t0` is not one."
    ]
    assert project.get_network_record("baseline").version.version_id == before


def test_a_slice_that_keeps_every_label_answers_the_warnings_the_network_holds() -> None:
    # Arrange
    project = Project.create("acme")
    labels = ["2030-01-01 12:00", "2030-01-02 00:00", "2030-01-02 12:00"]
    _save_network_that_skips_the_check(project, labels)

    # Act
    sliced = project.slice_timesteps("baseline", labels, title="slice")

    # Assert
    assert [(found.name, found.message) for found in sliced.constraint_warnings] == [
        (
            "daily",
            "The first day starts part-way through, at `2030-01-01 12:00`, so its limit "
            "covers only part of a day.",
        ),
        (
            "daily",
            "Days sum 2 weighted hours, not 24, so the limit covers about 0.083 days of dispatch.",
        ),
    ]


def test_new_labels_are_checked_against_the_version_read_so_a_write_since_is_a_conflict(
    warehouse_kind: WarehouseKind, monkeypatch: pytest.MonkeyPatch
) -> None:
    # Arrange
    project = Project.create("acme")
    network = Network("baseline", tz_ps_pypsa.FRAMEWORK_NAME)
    network.timesteps = ["2030-01-01", "2030-01-02"]
    network.add_component("Bus", "electricity")
    network.add_component("Generator", "gas", bus="electricity", p_nom=100.0)
    project.save_network(network, title="create")
    read_index = Project.get_series_index

    def read_then_write_a_constraint(self: Project, name: str) -> object:
        index = read_index(self, name)
        monkeypatch.setattr(Project, "get_series_index", read_index)
        self.update_constraints(name, [_DAILY], title="constrain")
        return index

    monkeypatch.setattr(Project, "get_series_index", read_then_write_a_constraint)

    # Act / Assert
    with pytest.raises(VersionConflictError):
        project.update_timesteps("baseline", ["t0", "t1"], title="relabel")
