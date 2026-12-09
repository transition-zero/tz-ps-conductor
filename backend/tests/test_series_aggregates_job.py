"""The second job of the tidy-up provider, over the current version of each network. A
version saved by an earlier release holds no file of its series aggregates, so a read that asks for
one groups every stored value; the job works that file out and stores it behind the
version."""

from __future__ import annotations

import json
from collections.abc import Callable

import pytest
from tz_ps_datawarehouse import SeriesAggregatesWriter, WarehouseKind
from tz_ps_datawarehouse.adapters.outbound.git_document_store import _git, _series_aggregates
from tz_ps_models import (
    TIME_KEY,
    NetworkKey,
    Panel,
    PanelQuery,
    SeriesAggregate,
    VersionId,
    ViewContent,
)

# Discovery is off in the test process, so without this import the framework is registered
# only if another test imported it first.
from tz_ps_pypsa import PyPSAFramework  # noqa: F401

from tz_ps_conductor.dependencies import (
    ENV_VAR,
    clear_dependencies,
    get_series_staging_space,
    get_warehouse,
)
from tz_ps_conductor.errors import ReadBudgetFullError
from tz_ps_conductor.network import Network
from tz_ps_conductor.project import Project, ProjectFactory
from tz_ps_conductor.read_limits import ReadBudget, ReadLimits
from tz_ps_conductor.tidy_up_jobs import (
    QUERY_ANSWERS_JOB,
    SERIES_AGGREGATES_JOB,
    TidyUpJobs,
    TidyUpPace,
)
from tz_ps_conductor.views import NetworkViews

FRAMEWORK = "pypsa"
KEY = NetworkKey(project="acme", name="baseline")

LONG = 600
"""Past the 512 values a stored version keeps in its document, so the version holds its
series as parquet, which is what a stored aggregate answers for."""


@pytest.fixture
def git_storage(monkeypatch: pytest.MonkeyPatch) -> None:
    """Named, rather than left to the default: only a git warehouse keeps a file of its
    own aggregates."""
    monkeypatch.setenv(ENV_VAR, json.dumps({"storage": {"warehouse_kind": WarehouseKind.GIT}}))
    clear_dependencies()


@pytest.fixture
def projects(git_storage: None) -> ProjectFactory:
    Project.create(KEY.project)
    return Project.build_factory(get_warehouse(), get_series_staging_space())


@pytest.fixture
def unversioned_projects(unversioned: None) -> ProjectFactory:
    Project.create(KEY.project)
    return Project.build_factory(get_warehouse(), get_series_staging_space())


def _build_budget() -> ReadBudget:
    return ReadBudget(ReadLimits().budget_bytes)


def _build_job(
    projects: ProjectFactory, aggregates_writer: SeriesAggregatesWriter | None = None
) -> TidyUpJobs:
    return TidyUpJobs(projects, _build_budget(), TidyUpPace(), aggregates_writer)


class _RecordingBudget(ReadBudget):
    """Records what each read reserved, so a test can compare it with DuckDB's own cap."""

    def __init__(self) -> None:
        super().__init__(ReadLimits().budget_bytes)
        self.reserved: list[int] = []

    def run_read_in_this_thread[T](self, size_bytes: int, read: Callable[[], T]) -> T:
        self.reserved.append(size_bytes)
        return super().run_read_in_this_thread(size_bytes, read)


class _FullBudget(ReadBudget):
    def __init__(self) -> None:
        super().__init__(ReadLimits().budget_bytes)

    def run_read_in_this_thread[T](self, size_bytes: int, read: Callable[[], T]) -> T:
        raise ReadBudgetFullError("the budget holds no free bytes")


def _a_writer_that_fails(*given: object) -> bool:
    """``write_stored_aggregates`` where the statement could not group the values, which
    its contract answers False for."""
    return False


def _refuse_the_query(*given: object, **named: object) -> dict[object, object]:
    raise AssertionError("the read grouped the stored values")


def _create_a_network_with_series(projects: ProjectFactory, name: str = KEY.name) -> NetworkKey:
    network = Network(name=name, framework=FRAMEWORK)
    network.timesteps = [f"t{step}" for step in range(LONG)]
    network.add_component("Bus", "b0")
    network.add_component("Load", "city", bus="b0", p_set=[float(step) for step in range(LONG)])
    projects.get(KEY.project).save_network(network, title="a version")
    return NetworkKey(project=KEY.project, name=name)


def _create_a_network_saved_before_the_means_file(projects: ProjectFactory) -> NetworkKey:
    """The save of an earlier release, which wrote no aggregates file into the
    version's commit."""
    with pytest.MonkeyPatch.context() as before_the_means_file:
        before_the_means_file.setattr(_git, "write_stored_aggregates", _a_writer_that_fails)
        return _create_a_network_with_series(projects)


def _save_the_network_again(projects: ProjectFactory) -> None:
    project = projects.get(KEY.project)
    network = project.get_network(KEY.name)
    network.add_component("Bus", "b1")
    project.save_network_version(network, title="a second version")


def _read_current_version_id(projects: ProjectFactory) -> VersionId:
    return projects.get(KEY.project).get_network_record(KEY.name).version.version_id


def _the_map_read_runs_no_aggregate_query(key: NetworkKey, version_id: VersionId) -> bool:
    """The read `GET …/components:columns` makes for its `aggregate`, with the query over
    the stored values refused: it answers only from the file the job stored."""
    with pytest.MonkeyPatch.context() as no_query:
        no_query.setattr(_series_aggregates, "_read_parquet_aggregates", _refuse_the_query)
        found = get_warehouse().networks.read_series_aggregates(
            key, [SeriesAggregate.MEAN], version_id=version_id
        )
    return found.aggregates != {}


def test_a_part_writes_the_aggregates_a_current_version_lacks(projects: ProjectFactory) -> None:
    """The version is read after a second save, because that is where the file the job
    stored is read: while the version is the current one, the warehouse answers the Map
    from the copy it keeps outside git."""
    # Arrange
    key = _create_a_network_saved_before_the_means_file(projects)
    filled = _read_current_version_id(projects)

    # Act
    assert _build_job(projects).run_scheduled_job(SERIES_AGGREGATES_JOB) is True

    # Assert
    _save_the_network_again(projects)
    assert _the_map_read_runs_no_aggregate_query(key, filled)


def test_a_part_answers_false_once_every_current_version_has_them(
    projects: ProjectFactory,
) -> None:
    # Arrange
    _create_a_network_with_series(projects)
    job = _build_job(projects)

    # Act, Assert
    assert job.run_scheduled_job(SERIES_AGGREGATES_JOB) is False


def test_a_version_the_statement_cannot_group_is_not_tried_again(
    projects: ProjectFactory,
) -> None:
    """The part that could not group the values records the version as tried, so the next
    firing, which walks the networks again, leaves it alone."""
    # Arrange
    _create_a_network_saved_before_the_means_file(projects)

    # Act
    assert (
        _build_job(projects, _a_writer_that_fails).run_scheduled_job(SERIES_AGGREGATES_JOB) is True
    )

    # Assert
    assert _build_job(projects).run_scheduled_job(SERIES_AGGREGATES_JOB) is False


def test_a_part_answers_false_once_the_firing_has_spent_its_time(
    projects: ProjectFactory,
) -> None:
    # Arrange
    _create_a_network_saved_before_the_means_file(projects)
    job = TidyUpJobs(projects, _build_budget(), TidyUpPace(firing_seconds=0.0))

    # Act, Assert
    assert job.run_scheduled_job(SERIES_AGGREGATES_JOB) is False


def test_a_part_answers_false_on_a_warehouse_that_keeps_no_aggregates(
    unversioned_projects: ProjectFactory,
) -> None:
    """A backend that keeps no file of its own has nothing for the job to fill in."""
    # Arrange
    _create_a_network_with_series(unversioned_projects)

    # Act, Assert
    assert _build_job(unversioned_projects).run_scheduled_job(SERIES_AGGREGATES_JOB) is False


def test_a_part_reserves_duckdbs_cap_while_it_groups_a_version(projects: ProjectFactory) -> None:
    """The statement groups the values inside DuckDB and writes a file, so the part holds
    DuckDB's cap and no array of its own. Without the reservation the process can hold the
    whole budget and that cap at once."""
    # Arrange
    _create_a_network_saved_before_the_means_file(projects)
    budget = _RecordingBudget()

    # Act
    TidyUpJobs(projects, budget, TidyUpPace()).run_scheduled_job(SERIES_AGGREGATES_JOB)

    # Assert
    assert budget.reserved == [ReadLimits().duckdb_memory_limit_bytes]


def test_a_firing_stops_and_writes_nothing_while_the_read_budget_is_full(
    projects: ProjectFactory,
) -> None:
    """A request waits for its bytes; the job must not, because it holds the scheduled
    jobs' one queue slot while it waits."""
    # Arrange
    _create_a_network_saved_before_the_means_file(projects)

    # Act
    answered = TidyUpJobs(projects, _FullBudget(), TidyUpPace()).run_scheduled_job(
        SERIES_AGGREGATES_JOB
    )

    # Assert
    assert answered is False
    assert _build_job(projects).run_scheduled_job(SERIES_AGGREGATES_JOB) is True


def _build_clock(seconds: list[float]) -> Callable[[], float]:
    """Answers each of ``seconds`` in turn, and the last one for ever after."""
    return lambda: seconds.pop(0) if len(seconds) > 1 else seconds[0]


def _save_a_view_over_the_series() -> None:
    panel = Panel(
        id="p1", query=PanelQuery(expression="Load.p_set", group_by=[TIME_KEY]), display={}
    )
    NetworkViews(get_warehouse().views, KEY).add(
        ViewContent(name="Overview", display={}, panels=(panel,))
    )


def test_each_job_works_in_a_window_of_its_own(projects: ProjectFactory) -> None:
    """The two jobs share one queue, so a part of one runs between two parts of the other.
    A window of 10.0 seconds and a multiple of 4.0 leave each firing 2.0 seconds of work.
    The query answers job opens its window at 0.0, so a part of the series aggregates job
    at 100.0 must still get its own 2.0 seconds, and must leave the other job the window it
    opened, which the part at 3.0 then finds spent."""
    # Arrange
    _create_a_network_saved_before_the_means_file(projects)
    _save_a_view_over_the_series()
    pace = TidyUpPace(
        firing_seconds=10.0,
        pause_multiple=4.0,
        read_seconds=_build_clock([0.0, 1.0, 100.0, 101.0, 3.0]),
    )
    job = TidyUpJobs(projects, _build_budget(), pace)

    # Act, Assert
    assert job.run_scheduled_job(QUERY_ANSWERS_JOB) is True
    assert job.run_scheduled_job(SERIES_AGGREGATES_JOB) is True
    assert job.run_scheduled_job(QUERY_ANSWERS_JOB) is False


def test_a_part_stops_reading_versions_once_its_window_closes(projects: ProjectFactory) -> None:
    """A long run of versions that already hold their aggregates would otherwise be read to
    the end in one part, which holds the one queue slot the exports share. A window of 10.0
    seconds and the default multiple leave the firing 5.0 seconds, so the clock's 50.0
    closes the window after the first version. Each version read reserves once."""
    # Arrange
    for name in ("one", "two", "three"):
        _create_a_network_with_series(projects, name)
    budget = _RecordingBudget()
    pace = TidyUpPace(firing_seconds=10.0, read_seconds=_build_clock([0.0, 1.0, 50.0]))

    # Act
    part = TidyUpJobs(projects, budget, pace).run_scheduled_job(SERIES_AGGREGATES_JOB)

    # Assert
    assert part is False
    assert len(budget.reserved) == 1
