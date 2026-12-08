"""The job that fills the store of value-query answers, over the warehouse the test config
names. A panel of the network's first view whose answer the current version does not hold
is the work the job finds."""

from __future__ import annotations

import os
import sys
import threading
from collections.abc import Sequence

import pytest
import tz_ps_models.query_answers as query_answers
from tz_ps_models import TIME_KEY, NetworkKey, Panel, PanelQuery, TimeWindow, ViewContent
from tz_ps_models.grouped_values import build_value_query
from tz_ps_ports import UnknownScheduledJobError

# Discovery is off in the test process, so without this import the framework is registered
# only if another test imported it first.
from tz_ps_pypsa import PyPSAFramework  # noqa: F401

from tz_ps_conductor.dependencies import get_series_staging_space, get_warehouse
from tz_ps_conductor.network import Network
from tz_ps_conductor.project import Project, ProjectFactory
from tz_ps_conductor.query_answers import (
    _LOWEST_PRIORITY,
    QUERY_ANSWERS_JOB,
    MissingAnswer,
    QueryAnswers,
    TidyUpPace,
)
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


_NO_TIME = 0.0


def _sleep_nothing(seconds: float) -> None:
    return None


def _build_job(projects: ProjectFactory, pace: TidyUpPace | None = None) -> QueryAnswers:
    return QueryAnswers(projects, TidyUpPace(sleep=_sleep_nothing) if pace is None else pace)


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


def test_a_part_stores_the_answer_it_worked_out(projects: ProjectFactory) -> None:
    # Arrange
    _save_a_view("Overview", [_panel("p1", DEMAND)])
    job = _build_job(projects)

    # Act
    assert job.run_scheduled_job(QUERY_ANSWERS_JOB) is True

    # Assert
    job.clear_the_walk()
    assert job.find_next_missing_answer() is None


def test_a_request_for_that_panel_reads_the_answer_the_part_stored(
    projects: ProjectFactory,
) -> None:
    """The one join a test must hold: the digest the job files an answer under is the digest
    a request for the same saved panel reads. It is read here through the call the route
    reads it through."""
    # Arrange
    panel = _panel("p1", DEMAND)
    _save_a_view("Overview", [panel])
    assert panel.query is not None

    # Act
    assert _build_job(projects).run_scheduled_job(QUERY_ANSWERS_JOB) is True

    # Assert
    project = projects.get(KEY.project)
    planned = project.read_value_plan(KEY.name, build_value_query(panel.query))
    assert project.find_stored_values(planned) is not None


def test_a_part_answers_false_once_nothing_is_left(projects: ProjectFactory) -> None:
    # Arrange
    _save_a_view("Overview", [_panel("p1", DEMAND)])
    job = _build_job(projects)
    job.run_scheduled_job(QUERY_ANSWERS_JOB)

    # Act, Assert
    assert job.run_scheduled_job(QUERY_ANSWERS_JOB) is False


def test_a_part_answers_false_once_the_firing_has_spent_its_time(
    projects: ProjectFactory,
) -> None:
    # Arrange
    _save_a_view("Overview", [_panel("p1", DEMAND), _panel("p2", CAPACITY)])
    job = _build_job(projects, TidyUpPace(firing_seconds=_NO_TIME, sleep=_sleep_nothing))

    # Act, Assert
    assert job.run_scheduled_job(QUERY_ANSWERS_JOB) is False


def test_a_part_pauses_for_a_multiple_of_the_time_the_panel_took(
    projects: ProjectFactory,
) -> None:
    # Arrange
    slept: list[float] = []
    _save_a_view("Overview", [_panel("p1", DEMAND)])
    job = _build_job(projects, TidyUpPace(pause_multiple=2.0, sleep=slept.append))

    # Act
    job.run_scheduled_job(QUERY_ANSWERS_JOB)

    # Assert
    assert len(slept) == 1
    assert slept[0] > 0.0


def test_a_part_of_an_unknown_name_is_refused(projects: ProjectFactory) -> None:
    with pytest.raises(UnknownScheduledJobError):
        _build_job(projects).run_scheduled_job("not-a-job")


def test_a_panel_the_language_refuses_does_not_stop_the_job(projects: ProjectFactory) -> None:
    # Arrange
    _save_a_view("Overview", [_panel("p1", "nonsense("), _panel("p2", DEMAND)])
    job = _build_job(projects)

    # Act, Assert
    assert job.run_scheduled_job(QUERY_ANSWERS_JOB) is True
    assert job.run_scheduled_job(QUERY_ANSWERS_JOB) is True
    assert job.run_scheduled_job(QUERY_ANSWERS_JOB) is False


def test_a_panel_the_language_refuses_is_not_tried_by_a_later_firing(
    projects: ProjectFactory,
) -> None:
    """The refused panel is filed under its digest as tried, so a firing that walks the
    networks again does not work it out a second time."""
    # Arrange
    _save_a_view("Overview", [_panel("p1", "nonsense(")])
    job = _build_job(projects)
    assert job.run_scheduled_job(QUERY_ANSWERS_JOB) is True
    job.clear_the_walk()

    # Act, Assert
    assert job.find_next_missing_answer() is None


def test_a_part_runs_on_a_thread_of_its_own_and_not_the_caller_s(
    projects: ProjectFactory,
) -> None:
    # Arrange
    threads: list[int] = []
    _save_a_view("Overview", [_panel("p1", DEMAND)])
    job = _build_job(projects, TidyUpPace(sleep=_sleep_nothing, record_thread=threads.append))

    # Act
    job.run_scheduled_job(QUERY_ANSWERS_JOB)

    # Assert
    assert len(threads) == 1
    assert threads[0] != threading.get_ident()


def test_the_part_s_thread_asks_for_the_lowest_priority_on_linux(
    projects: ProjectFactory, monkeypatch: pytest.MonkeyPatch
) -> None:
    # Arrange
    asked: list[tuple[int, int, int]] = []
    _save_a_view("Overview", [_panel("p1", DEMAND)])
    monkeypatch.setattr(sys, "platform", "linux")
    monkeypatch.setattr(
        os, "setpriority", lambda which, who, value: asked.append((which, who, value))
    )
    job = _build_job(projects, TidyUpPace(sleep=_sleep_nothing))

    # Act
    job.run_scheduled_job(QUERY_ANSWERS_JOB)

    # Assert
    assert asked == [(os.PRIO_PROCESS, 0, _LOWEST_PRIORITY)]


def test_the_part_asks_for_no_priority_change_on_a_mac(
    projects: ProjectFactory, monkeypatch: pytest.MonkeyPatch
) -> None:
    """On a mac the call would move the whole process, which would slow every request."""
    # Arrange
    asked: list[object] = []
    _save_a_view("Overview", [_panel("p1", DEMAND)])
    monkeypatch.setattr(sys, "platform", "darwin")
    monkeypatch.setattr(os, "setpriority", lambda *given: asked.append(given))
    job = _build_job(projects, TidyUpPace(sleep=_sleep_nothing))

    # Act
    job.run_scheduled_job(QUERY_ANSWERS_JOB)

    # Assert
    assert asked == []


def test_a_panel_whose_answer_is_too_large_is_not_tried_by_a_later_firing(
    projects: ProjectFactory, monkeypatch: pytest.MonkeyPatch
) -> None:
    # Arrange
    _save_a_view("Overview", [_panel("p1", DEMAND)])
    monkeypatch.setattr(query_answers, "MAX_STORED_ANSWER_NUMBERS", 1)
    job = _build_job(projects)
    assert job.run_scheduled_job(QUERY_ANSWERS_JOB) is True
    job.clear_the_walk()

    # Act, Assert
    assert job.find_next_missing_answer() is None
