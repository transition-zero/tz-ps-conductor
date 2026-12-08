"""The job that fills the store of value-query answers, over the warehouse the test config
names. A panel of the network's first view whose answer the current version does not hold
is the work the job finds."""

from __future__ import annotations

from collections.abc import Sequence

import pytest
from tz_ps_models import TIME_KEY, NetworkKey, Panel, PanelQuery, TimeWindow, ViewContent

# Discovery is off in the test process, so without this import the framework is registered
# only if another test imported it first.
from tz_ps_pypsa import PyPSAFramework  # noqa: F401

from tz_ps_conductor.dependencies import get_series_staging_space, get_warehouse
from tz_ps_conductor.network import Network
from tz_ps_conductor.project import Project, ProjectFactory
from tz_ps_conductor.query_answers import MissingAnswer, QueryAnswers
from tz_ps_conductor.views import NetworkViews

FRAMEWORK = "pypsa"
KEY = NetworkKey(project="acme", name="baseline")

DEMAND = "Load.p_set"
CAPACITY = "Generator.p_nom"


@pytest.fixture
def projects(isolated_home: object) -> ProjectFactory:
    project = Project.create(KEY.project)
    _save_the_network(project)
    return Project.build_factory(get_warehouse(), get_series_staging_space())


def _save_the_network(project: Project) -> None:
    network = Network(name=KEY.name, framework=FRAMEWORK)
    network.timesteps = ["t0", "t1"]
    network.add_component("Bus", "b0")
    network.add_component("Load", "load_1", bus="b0", p_set=500.0)
    network.add_component("Generator", "gas", bus="b0", p_nom=70.0)
    project.save_network(network, title="a version")


def _save_the_network_again(project: Project) -> None:
    network = project.get_network(KEY.name)
    network.add_component("Bus", "b1")
    project.save_network_version(network, title="a second version")


def _build_job(projects: ProjectFactory) -> QueryAnswers:
    return QueryAnswers(projects)


def _panel(panel_id: str, expression: str) -> Panel:
    return Panel(
        id=panel_id,
        query=PanelQuery(expression=expression, group_by=[TIME_KEY]),
        display={},
    )


def _metric_panel(panel_id: str, expression: str) -> Panel:
    """A metric card over no time axis: it saves no window, no group and no limit."""
    return Panel(id=panel_id, query=PanelQuery(expression=expression), display={})


def _markdown_panel(panel_id: str) -> Panel:
    return Panel(id=panel_id, query=None, display={"kind": "markdown"})


def _save_a_view(name: str, panels: Sequence[Panel]) -> None:
    NetworkViews(get_warehouse().views, KEY).add(
        ViewContent(name=name, display={}, panels=tuple(panels))
    )


def _store_the_answer_for(found: MissingAnswer | None) -> None:
    assert found is not None
    get_warehouse().networks.write_query_answers(
        found.key, {found.digest: '{"format": 1}'}, version_id=found.version_id
    )


def _read_current_version_id(projects: ProjectFactory) -> str:
    return projects.get(KEY.project).get_network_record(KEY.name).version.version_id


def test_the_job_finds_a_panel_of_the_first_view_with_no_stored_answer(
    projects: ProjectFactory,
) -> None:
    # Arrange
    _save_a_view("Overview", [_panel("p1", DEMAND)])

    # Act
    found = _build_job(projects).find_next_missing_answer()

    # Assert
    assert found is not None
    assert found.key == KEY
    assert found.query.expression == DEMAND


def test_the_job_finds_nothing_once_every_panel_of_the_first_view_is_answered(
    projects: ProjectFactory,
) -> None:
    # Arrange
    _save_a_view("Overview", [_panel("p1", DEMAND)])
    job = _build_job(projects)
    _store_the_answer_for(job.find_next_missing_answer())
    job.clear_the_walk()

    # Act, Assert
    assert job.find_next_missing_answer() is None


def test_the_job_leaves_the_second_view_alone(projects: ProjectFactory) -> None:
    # Arrange
    _save_a_view("Overview", [_panel("p1", DEMAND)])
    _save_a_view("Results", [_panel("p2", CAPACITY)])
    job = _build_job(projects)
    _store_the_answer_for(job.find_next_missing_answer())
    job.clear_the_walk()

    # Act, Assert
    assert job.find_next_missing_answer() is None


def test_the_job_keeps_its_place_in_the_walk_between_calls(projects: ProjectFactory) -> None:
    """Two panels, neither answered: a second call that walked again would answer the first
    panel a second time, so the parts of one firing would never reach the second."""
    # Arrange
    _save_a_view("Overview", [_panel("p1", DEMAND), _panel("p2", CAPACITY)])
    job = _build_job(projects)

    # Act
    first = job.find_next_missing_answer()
    second = job.find_next_missing_answer()

    # Assert
    assert first is not None
    assert second is not None
    assert first.digest != second.digest


def test_the_job_follows_the_stored_tab_order_and_not_a_view_name(
    projects: ProjectFactory,
) -> None:
    """Which view is first comes from storage alone."""
    # Arrange
    _save_a_view("Results", [_panel("p2", CAPACITY)])
    _save_a_view("Overview", [_panel("p1", DEMAND)])

    # Act
    found = _build_job(projects).find_next_missing_answer()

    # Assert
    assert found is not None
    assert found.query.expression == CAPACITY


def test_the_job_finds_a_panel_that_saves_no_window_and_no_limits(
    projects: ProjectFactory,
) -> None:
    """A metric card over no time axis saves none of the three, so their absence must never
    stop a panel being answered."""
    # Arrange
    _save_a_view("Overview", [_metric_panel("p1", f"sum({DEMAND})")])

    # Act
    found = _build_job(projects).find_next_missing_answer()

    # Assert
    assert found is not None
    assert found.query.time == TimeWindow()
    assert found.query.limits == {}


def test_the_job_leaves_a_panel_that_reads_no_numbers_alone(projects: ProjectFactory) -> None:
    # Arrange
    _save_a_view("Overview", [_markdown_panel("p1")])

    # Act, Assert
    assert _build_job(projects).find_next_missing_answer() is None


def test_the_job_finds_a_panel_of_the_current_version_and_not_an_older_one(
    projects: ProjectFactory,
) -> None:
    # Arrange
    _save_a_view("Overview", [_panel("p1", DEMAND)])
    older = _read_current_version_id(projects)
    _save_the_network_again(projects.get(KEY.project))
    current = _read_current_version_id(projects)
    assert current != older, "the warehouse gave the second save the version id of the first"

    # Act
    found = _build_job(projects).find_next_missing_answer()

    # Assert
    assert found is not None
    assert found.version_id == current
