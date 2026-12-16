"""The job that fills the store of value-query answers, over the warehouse the test config
names. A panel of the network's first view whose answer the current version does not hold
is the work the job finds."""

from __future__ import annotations

import os
import sys
import threading
from collections.abc import Callable, Sequence

import pytest
import tz_ps_models.query_answers as query_answers
from tz_ps_datawarehouse import MAX_STORED_ANSWERS_FOR_A_VERSION
from tz_ps_models import (
    MAXIMUM_PANELS,
    TIME_KEY,
    GroupedValues,
    NetworkKey,
    Panel,
    PanelQuery,
    TimeWindow,
    ViewContent,
)
from tz_ps_models.grouped_values import build_value_query
from tz_ps_models.query_answers import MAX_STORED_ANSWER_NUMBERS, build_answer_key
from tz_ps_ports import UnknownScheduledJobError, build_log_context

# Discovery is off in the test process, so without this import the framework is registered
# only if another test imported it first.
from tz_ps_pypsa import PyPSAFramework  # noqa: F401

import tz_ps_conductor.tidy_up_jobs as job_parts
from tz_ps_conductor.dependencies import get_series_staging_space, get_warehouse
from tz_ps_conductor.errors import ReadBudgetFullError
from tz_ps_conductor.network import Network
from tz_ps_conductor.project import Project, ProjectFactory
from tz_ps_conductor.read_limits import ReadBudget, ReadLimits
from tz_ps_conductor.tidy_up_jobs import (
    _LOWEST_PRIORITY,
    QUERY_ANSWERS_JOB,
    SERIES_AGGREGATES_JOB,
    MissingAnswer,
    TidyUpJobs,
    TidyUpPace,
)
from tz_ps_conductor.value_queries import PlannedValues
from tz_ps_conductor.views import NetworkViews

FRAMEWORK = "pypsa"
KEY = NetworkKey(project="acme", name="baseline")

HOURLY_SNAPSHOTS = [
    f"2019-01-{day:02d}T{hour:02d}:00" for day in range(1, 11) for hour in range(24)
]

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

_LOOKUP_BYTES = ReadLimits().calculate_held_bytes(
    MAX_STORED_ANSWERS_FOR_A_VERSION * MAX_STORED_ANSWER_NUMBERS
)
"""What the walk reserves while it reads one version's answers: the caps on how many
answers a version keeps and how many numbers one answer holds."""


class _ReadingBudget(ReadBudget):
    """Records what each read reserved, so a test can compare it with what a request for
    the same panel reserves."""

    def __init__(self) -> None:
        super().__init__(ReadLimits().budget_bytes)
        self.reserved: list[int] = []

    def run_read_in_this_thread[T](self, size_bytes: int, read: Callable[[], T]) -> T:
        self.reserved.append(size_bytes)
        return super().run_read_in_this_thread(size_bytes, read)


class _OrderedBudget(ReadBudget):
    """Records when a reservation starts and ends, so a test can place the write between
    them."""

    def __init__(self, events: list[str]) -> None:
        super().__init__(ReadLimits().budget_bytes)
        self._events = events

    def run_read_in_this_thread[T](self, size_bytes: int, read: Callable[[], T]) -> T:
        self._events.append("reserved")
        try:
            return super().run_read_in_this_thread(size_bytes, read)
        finally:
            self._events.append("freed")


class _FullBudget(ReadBudget):
    def __init__(self) -> None:
        super().__init__(ReadLimits().budget_bytes)

    def run_read_in_this_thread[T](self, size_bytes: int, read: Callable[[], T]) -> T:
        raise ReadBudgetFullError("the budget holds no free bytes")


class _Clock:
    """Answers each of ``seconds`` in turn, and the last one for ever after."""

    def __init__(self, seconds: Sequence[float]) -> None:
        self._seconds = list(seconds)

    def __call__(self) -> float:
        return self._seconds.pop(0) if len(self._seconds) > 1 else self._seconds[0]


def _build_job(
    projects: ProjectFactory,
    pace: TidyUpPace | None = None,
    budget: ReadBudget | None = None,
) -> TidyUpJobs:
    return TidyUpJobs(
        projects,
        ReadBudget(ReadLimits().budget_bytes) if budget is None else budget,
        TidyUpPace() if pace is None else pace,
    )


def _panel(panel_id: str, expression: str) -> Panel:
    return Panel(
        id=panel_id,
        query=PanelQuery(expression=expression, group_by=[TIME_KEY]),
        display={},
    )


def _metric_panel(panel_id: str, expression: str) -> Panel:
    """A metric card over no time axis: it saves no window, no group and no limit."""
    return Panel(id=panel_id, query=PanelQuery(expression=expression), display={})


def _panel_grouped_by_one_key_twice(panel_id: str) -> Panel:
    """A shape the panel schema admits and ``validate_value_query`` refuses."""
    return Panel(
        id=panel_id,
        query=PanelQuery(expression=DEMAND, group_by=[TIME_KEY, TIME_KEY]),
        display={},
    )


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


_MOVED_RUN_VALUES = "measures/run-1"
"""The revision a version's run values would move to once a measures write gave it some.
Every version here holds none, so its revision is "" until a test moves it."""


def _move_the_run_values(monkeypatch: pytest.MonkeyPatch) -> None:
    """Puts the one effect a measures write has on a read in place: the version keeps its
    id, and the revision of its run values moves. The write itself needs a solve."""
    networks = get_warehouse().networks
    monkeypatch.setattr(
        networks, "read_run_values_revision", lambda *arguments, **named: _MOVED_RUN_VALUES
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


def test_a_panel_whose_answer_an_earlier_format_wrote_is_found_again(
    projects: ProjectFactory,
) -> None:
    """A reader gets no numbers out of an answer an earlier ``ANSWER_FORMAT`` wrote, so the
    panel is cold until something fills it again. A job that counted that text as held would
    leave every panel stored before the bump to the next viewer."""
    # Arrange
    _save_a_view("Overview", [_panel("p1", DEMAND)])
    job = _build_job(projects)
    found = job.find_next_missing_answer()
    assert found is not None
    get_warehouse().networks.write_query_answers(
        found.key, {found.digest: '{"format": 0, "answer": {}}'}, version_id=found.version_id
    )
    job.clear_the_walk()

    # Act
    again = job.find_next_missing_answer()

    # Assert
    assert again is not None
    assert again.digest == found.digest


def test_a_tried_panel_stays_tried_whatever_the_format_check_says(
    projects: ProjectFactory,
) -> None:
    """The marker a tried panel is filed under holds no answer and no format, and it must
    still count as held, or every firing would work that panel out again."""
    # Arrange
    _save_a_view("Overview", [_panel("p1", DEMAND)])
    job = _build_job(projects)
    found = job.find_next_missing_answer()
    assert found is not None
    get_warehouse().networks.write_query_answers(
        found.key, {found.digest: ""}, version_id=found.version_id
    )
    job.clear_the_walk()

    # Act, Assert
    assert job.find_next_missing_answer() is None


def test_the_job_answers_a_panel_on_a_budget_below_the_walk_s_worst_case(
    projects: ProjectFactory,
) -> None:
    """A budget under what one version's answers could hold is a legal config, so the walk
    asks for the whole budget rather than for bytes the budget could never grant. A
    reservation above the budget never starts, and the job would then store nothing."""
    # Arrange
    _save_a_view("Overview", [_panel("p1", DEMAND)])
    small = ReadLimits(budget_bytes=_LOOKUP_BYTES // 2, duckdb_memory_limit_bytes=1024)
    on_a_small_budget = Project.build_factory(
        get_warehouse(), get_series_staging_space(), read_limits=small
    )
    job = _build_job(on_a_small_budget, budget=ReadBudget(small.budget_bytes))

    # Act
    more = job.run_scheduled_job(QUERY_ANSWERS_JOB)

    # Assert
    assert more is True
    job.clear_the_walk()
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


def test_the_job_asks_for_the_answer_of_the_run_values_the_version_holds(
    projects: ProjectFactory, monkeypatch: pytest.MonkeyPatch
) -> None:
    """The job and a request must build one key. A key the job built on the run values of
    no version is a key no request for the same panel ever reads, so every answer the job
    stored would be worked out again."""
    # Arrange
    panel = _panel("p1", DEMAND)
    _save_a_view("Overview", [panel])
    assert panel.query is not None
    _move_the_run_values(monkeypatch)

    # Act
    found = _build_job(projects).find_next_missing_answer()

    # Assert
    assert found is not None
    planned = projects.get(KEY.project).read_value_plan(KEY.name, build_value_query(panel.query))
    assert planned.run_values_revision == _MOVED_RUN_VALUES
    assert found.run_values_revision == _MOVED_RUN_VALUES
    assert found.digest == build_answer_key(
        planned.record, planned.query, planned.run_values_revision
    )


def test_a_view_of_every_panel_it_may_hold_settles(projects: ProjectFactory) -> None:
    """A version keeps one answer for each panel a view may hold, so the last panel answered
    drops none of the earlier ones. Under a lower cap the firings answer the same view for
    ever, and four such networks leave a fifth no part."""
    # Arrange
    panels = [_panel(f"p{index}", f"{DEMAND} + {index}") for index in range(MAXIMUM_PANELS)]
    _save_a_view("Overview", panels)
    job = _build_job(projects)

    # Act
    for _ in range(MAXIMUM_PANELS + 1):
        if job.run_scheduled_job(QUERY_ANSWERS_JOB) is False:
            break

    # Assert
    job.clear_the_walk()
    assert job.find_next_missing_answer() is None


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
    job = _build_job(projects, TidyUpPace(firing_seconds=_NO_TIME))

    # Act, Assert
    assert job.run_scheduled_job(QUERY_ANSWERS_JOB) is False


def test_a_firing_stops_taking_parts_once_it_has_worked_its_share_of_the_window(
    projects: ProjectFactory,
) -> None:
    """The firing takes its pause by ending, and never by sleeping: a part that slept would
    hold the one queue slot the exports share. A multiple of 4.0 over a window of 10.0
    seconds leaves the firing 2.0 seconds of work."""
    # Arrange
    _save_a_view("Overview", [_panel("p1", DEMAND), _panel("p2", CAPACITY)])
    clock = _Clock([0.0, 1.0, 3.0])
    pace = TidyUpPace(firing_seconds=10.0, pause_multiple=4.0, read_seconds=clock)
    job = _build_job(projects, pace)

    # Act
    first = job.run_scheduled_job(QUERY_ANSWERS_JOB)
    second = job.run_scheduled_job(QUERY_ANSWERS_JOB)

    # Assert
    assert first is True
    assert second is False


def test_a_firing_that_runs_every_part_it_may_leaves_the_next_firing_a_window(
    projects: ProjectFactory, monkeypatch: pytest.MonkeyPatch
) -> None:
    """No part of a firing that reaches the runner's part limit answers False, so the window
    would stay open and the next firing would spend its first part closing it."""
    # Arrange
    monkeypatch.setattr(job_parts, "MAX_PARTS_PER_FIRING", 1)
    _save_a_view("Overview", [_panel("p1", DEMAND), _panel("p2", CAPACITY)])
    clock = _Clock([0.0, 1.0, 300.0, 301.0])
    job = _build_job(
        projects, TidyUpPace(firing_seconds=10.0, pause_multiple=4.0, read_seconds=clock)
    )

    # Act
    first = job.run_scheduled_job(QUERY_ANSWERS_JOB)
    second = job.run_scheduled_job(QUERY_ANSWERS_JOB)

    # Assert
    assert (first, second) == (True, True)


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
    job = _build_job(projects, TidyUpPace(record_thread=threads.append))

    # Act
    job.run_scheduled_job(QUERY_ANSWERS_JOB)

    # Assert
    assert len(threads) == 1
    assert threads[0] != threading.get_ident()


@pytest.mark.skipif(not hasattr(os, "setpriority"), reason="this platform has no setpriority")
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
    job = _build_job(projects, TidyUpPace())

    # Act
    job.run_scheduled_job(QUERY_ANSWERS_JOB)

    # Assert
    assert asked == [(os.PRIO_PROCESS, 0, _LOWEST_PRIORITY)]


@pytest.mark.skipif(not hasattr(os, "setpriority"), reason="this platform has no setpriority")
def test_the_part_asks_for_no_priority_change_on_a_mac(
    projects: ProjectFactory, monkeypatch: pytest.MonkeyPatch
) -> None:
    """On a mac the call would move the whole process, which would slow every request."""
    # Arrange
    asked: list[object] = []
    _save_a_view("Overview", [_panel("p1", DEMAND)])
    monkeypatch.setattr(sys, "platform", "darwin")
    monkeypatch.setattr(os, "setpriority", lambda *given: asked.append(given))
    job = _build_job(projects, TidyUpPace())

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


def test_a_part_reserves_the_bytes_a_request_for_the_same_panel_reserves(
    projects: ProjectFactory,
) -> None:
    """The job reads under the budget every request obeys, so two charts and the job
    together can never hold more than the budget allows."""
    # Arrange
    panel = _panel("p1", DEMAND)
    _save_a_view("Overview", [panel])
    assert panel.query is not None
    budget = _ReadingBudget()

    # Act
    _build_job(projects, budget=budget).run_scheduled_job(QUERY_ANSWERS_JOB)

    # Assert
    planned = projects.get(KEY.project).read_value_plan(KEY.name, build_value_query(panel.query))
    assert budget.reserved == [_LOOKUP_BYTES, planned.reservation_bytes]


def test_the_walk_for_the_next_panel_reserves_the_answers_it_may_parse(
    projects: ProjectFactory,
) -> None:
    """A read of one stored answer parses every answer its version holds, so the walk takes
    those bytes from the budget as well."""
    # Arrange
    _save_a_view("Overview", [_panel("p1", DEMAND)])
    budget = _ReadingBudget()

    # Act
    _build_job(projects, budget=budget).find_next_missing_answer()

    # Assert
    assert budget.reserved == [_LOOKUP_BYTES]


def test_a_firing_stops_and_reads_nothing_while_the_read_budget_is_full(
    projects: ProjectFactory,
) -> None:
    """A request waits for its bytes; the job must not, because it holds the scheduled
    jobs' one queue slot while it waits."""
    # Arrange
    _save_a_view("Overview", [_panel("p1", DEMAND)])
    job = _build_job(projects, budget=_FullBudget())

    # Act
    answered = job.run_scheduled_job(QUERY_ANSWERS_JOB)

    # Assert
    assert answered is False
    assert _build_job(projects).find_next_missing_answer() is not None


def test_a_panel_a_storage_failure_touched_is_tried_by_a_later_firing(
    projects: ProjectFactory, monkeypatch: pytest.MonkeyPatch
) -> None:
    """A record lock, a full disk or a DuckDB spill failure can succeed on the next firing,
    so such a panel must not be filed as tried."""
    # Arrange
    _save_a_view("Overview", [_panel("p1", DEMAND)])

    def fail(self: Project, planned: object) -> object:
        raise OSError("the disk is full")

    monkeypatch.setattr(Project, "read_planned_values", fail)
    job = _build_job(projects)
    assert job.run_scheduled_job(QUERY_ANSWERS_JOB) is True

    # Act
    monkeypatch.undo()
    job.clear_the_walk()

    # Assert
    assert job.find_next_missing_answer() is not None


@pytest.mark.parametrize("job_name", [QUERY_ANSWERS_JOB, SERIES_AGGREGATES_JOB])
def test_the_part_s_thread_holds_the_name_of_the_job_it_runs(
    projects: ProjectFactory, job_name: str
) -> None:
    """Every warning the part writes names its job, so an operator finds the job's failures
    in the log."""
    # Arrange
    held: list[dict[str, str]] = []

    def record(thread_id: int) -> None:
        held.append(build_log_context())

    job = _build_job(projects, TidyUpPace(record_thread=record))

    # Act
    job.run_scheduled_job(job_name)

    # Assert
    assert held == [{"job": job_name}]


def test_the_part_s_thread_does_not_hold_a_stop_back(projects: ProjectFactory) -> None:
    """A daemon thread, so a process that stops does not wait on the part's read."""
    # Arrange
    _save_a_view("Overview", [_panel("p1", DEMAND)])
    made: list[threading.Thread] = []
    build_thread = threading.Thread
    caller = threading.current_thread()

    def record(*arguments: object, **given: object) -> threading.Thread:
        built = build_thread(*arguments, **given)  # type: ignore[arg-type]
        # The patch is process-wide, and an earlier test's runner, still stopping, starts
        # threads of its own, some of them parts of this same job.
        if threading.current_thread() is caller:
            made.append(built)
        return built

    # Act
    with pytest.MonkeyPatch.context() as patching:
        patching.setattr(threading, "Thread", record)
        _build_job(projects).run_scheduled_job(QUERY_ANSWERS_JOB)

    # Assert
    assert [thread.daemon for thread in made] == [True]


def test_a_firing_whose_part_raised_is_cleared_for_the_next_firing(
    projects: ProjectFactory, monkeypatch: pytest.MonkeyPatch
) -> None:
    """The window would otherwise stay open, and the next firing would answer False at once
    and lose its five minutes."""
    # Arrange
    _save_a_view("Overview", [_panel("p1", DEMAND)])
    clock = _Clock([0.0, 1.0, 5.0, 6.0])
    job = _build_job(
        projects, TidyUpPace(firing_seconds=10.0, pause_multiple=4.0, read_seconds=clock)
    )

    def fail(self: TidyUpJobs) -> object:
        raise RuntimeError("the walk failed")

    monkeypatch.setattr(TidyUpJobs, "find_next_missing_answer", fail)
    with pytest.raises(RuntimeError):
        job.run_scheduled_job(QUERY_ANSWERS_JOB)
    monkeypatch.undo()

    # Act, Assert
    assert job.run_scheduled_job(QUERY_ANSWERS_JOB) is True


def test_a_panel_whose_query_shape_the_version_refuses_is_not_tried_by_a_later_firing(
    projects: ProjectFactory,
) -> None:
    """A later firing can do no better on a shape the check refuses, and a run of such
    panels left missing would spend every part of every firing on them."""
    # Arrange
    _save_a_view("Overview", [_panel_grouped_by_one_key_twice("p1")])
    job = _build_job(projects)
    assert job.run_scheduled_job(QUERY_ANSWERS_JOB) is True
    job.clear_the_walk()

    # Act, Assert
    assert job.find_next_missing_answer() is None


def test_a_part_holds_its_reservation_until_the_answer_is_written(
    projects: ProjectFactory, monkeypatch: pytest.MonkeyPatch
) -> None:
    """The answer stays in memory until the write ends, and the write serializes it again,
    so a request must not be given those bytes while the write runs."""
    # Arrange
    _save_a_view("Overview", [_panel("p1", DEMAND)])
    events: list[str] = []
    write_stored_values = Project.write_stored_values

    def record_the_write(self: Project, planned: PlannedValues, grouped: GroupedValues) -> None:
        events.append("wrote")
        write_stored_values(self, planned, grouped)

    monkeypatch.setattr(Project, "write_stored_values", record_the_write)

    # Act
    _build_job(projects, budget=_OrderedBudget(events)).run_scheduled_job(QUERY_ANSWERS_JOB)

    # Assert
    assert events[-3:] == ["reserved", "wrote", "freed"]


@pytest.mark.skipif(not hasattr(os, "setpriority"), reason="this platform has no setpriority")
def test_a_part_whose_priority_call_is_refused_raises_rather_than_reporting_no_work(
    projects: ProjectFactory, monkeypatch: pytest.MonkeyPatch
) -> None:
    """A sandbox can refuse the call. Reported as no work left, the firing would close and
    every later firing would close as well, with no line in the log to say why."""
    # Arrange
    _save_a_view("Overview", [_panel("p1", DEMAND)])
    monkeypatch.setattr(sys, "platform", "linux")
    monkeypatch.setattr(os, "setpriority", _refuse_the_priority_change)
    job = _build_job(projects)

    # Act, Assert
    with pytest.raises(PermissionError):
        job.run_scheduled_job(QUERY_ANSWERS_JOB)


def _refuse_the_priority_change(*given: object) -> None:
    raise PermissionError("the sandbox refuses a priority change")


@pytest.fixture
def one_network_of_hourly_snapshots(isolated_home: object) -> ProjectFactory:
    """One network, of ten days of hourly snapshots, that has saved no view."""
    project = Project.create("acme")
    network = Network(name=KEY.name, framework=FRAMEWORK)
    network.timesteps = HOURLY_SNAPSHOTS
    network.add_component("Bus", "b0")
    network.add_component("Load", "load_1", bus="b0", p_set=500.0)
    project.save_network(network, title="a version")
    return Project.build_factory(get_warehouse(), get_series_staging_space())


def _list_every_missing_answer(job: TidyUpJobs) -> list[MissingAnswer]:
    found: list[MissingAnswer] = []
    while (answer := job.find_next_missing_answer()) is not None:
        found.append(answer)
    return found


def test_the_job_asks_the_starting_views_of_a_network_that_has_saved_none(
    projects: ProjectFactory,
) -> None:
    """A client draws the framework's starting views for such a network, so a page load
    asks their queries and the job must answer them."""
    # Act
    found = _build_job(projects).find_next_missing_answer()

    # Assert
    expected = PyPSAFramework().starting_views.build_for_timesteps(["t0", "t1"])
    first = expected[0].panels[0].query
    assert first is not None
    assert found is not None
    assert found.query == build_value_query(first)


def test_a_starting_panel_over_time_asks_the_window_the_network_opens_on(
    one_network_of_hourly_snapshots: ProjectFactory,
) -> None:
    """The window is the network's, not the document's: ten days of hourly snapshots open
    on the first week."""
    # Arrange
    job = _build_job(one_network_of_hourly_snapshots)

    # Act
    found = _list_every_missing_answer(job)

    # Assert
    windows = [answer.query.time for answer in found if answer.query.group_by[:1] == (TIME_KEY,)]
    assert windows == [TimeWindow(offset=0, limit=168), TimeWindow(offset=0, limit=168)]
