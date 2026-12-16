"""What every NetworkWarehouse does with measures added to a run's version after its solve,
as the measures backfill adds them."""

from __future__ import annotations

from collections.abc import Callable
from typing import Any

import pytest
from tz_ps_datawarehouse import (
    DerivedValuesChange,
    NetworkNotFoundError,
    NetworkWarehouse,
    ProjectWarehouse,
    RunValuesNotKeptError,
    SolveResult,
    VersionNotFoundError,
)
from tz_ps_models import (
    MeasureFailure,
    NetworkKey,
    NetworkModel,
    NetworkStatus,
    ProjectModel,
    RunAttempt,
    RunValueKind,
    RunValueName,
    RunValuesQuery,
    VersionId,
    VersionInfo,
)
from tz_ps_ports import StoredObject

KEY = NetworkKey(project="acme", name="baseline")

HELD = [
    ("measure", "supply", "Generator", "gas", None, None, 900.0),
    ("measure", "supply", "Generator", "gas", None, 0, 500.0),
    ("measure", "supply", "Generator", "gas", None, 1, 400.0),
]

ADDED = [
    ("measure", "revenue", "Generator", "gas", None, None, 70.0),
    ("measure", "supply", "Generator", "gas", None, None, 1.0),
    ("measure", "supply", "Generator", "gas", None, 0, 1.0),
]


def _measures(*names: str) -> list[RunValueName]:
    return [RunValueName(RunValueKind.MEASURE, name) for name in names]


@pytest.fixture(autouse=True)
def clear_registry(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr("tz_ps_models.framework._frameworks", {})


@pytest.fixture()
def stored(networks: NetworkWarehouse, projects: ProjectWarehouse) -> NetworkWarehouse:
    projects.create(ProjectModel(name=KEY.project))
    network = NetworkModel(project_name=KEY.project, name=KEY.name, framework_name="pypsa")
    network.timesteps = ("t0", "t1")
    networks.add(network, "create network")
    return networks


def _solve(
    stored: NetworkWarehouse,
    build_solved_handover: Callable[..., Any],
    run_values: list[tuple[Any, ...]] | None = HELD,
) -> VersionInfo:
    parent = stored.get_record(KEY).version.version_id
    solved = build_solved_handover(status=NetworkStatus.SUCCEEDED, run_values=run_values)
    return stored.update(
        KEY,
        SolveResult(RunAttempt(run_id="run-1", attempt_id="job-1"), solved.handover),
        "results",
        parent_version_id=parent,
    )


def _added(
    build_solved_handover: Callable[..., Any],
    rows: list[tuple[Any, ...]] = ADDED,
    computed: tuple[str, ...] = ("revenue", "supply"),
) -> StoredObject:
    held: StoredObject | None = build_solved_handover(
        run_values=rows, computed_measures=computed, prefix="measures/run-1"
    ).handover.run_values
    assert held is not None
    return held


OPEX_FAILED = MeasureFailure("opex", "SolveFailedError: out of memory", "12")

ANSWER_DIGEST = "the-digest-of-a-chart-s-query"
ANSWER_TEXT = '{"format": 1}'


def _store_an_answer_on(stored: NetworkWarehouse, version_id: VersionId) -> None:
    stored.write_query_answers(KEY, {ANSWER_DIGEST: ANSWER_TEXT}, version_id=version_id)


def _find_the_answer_on(stored: NetworkWarehouse, version_id: VersionId) -> str | None:
    return stored.find_query_answer(KEY, ANSWER_DIGEST, version_id=version_id)


def _read_totals(stored: NetworkWarehouse, version_id: VersionId) -> dict[str, float]:
    table = stored.read_run_values(KEY, RunValuesQuery(), version_id=version_id)
    return {group.name: group.total for group in table.groups}


class TestABackendThatKeepsNone:
    @pytest.fixture(autouse=True)
    def _only_without_run_values(self, keeps_run_values: bool) -> None:
        if keeps_run_values:
            pytest.skip("this backend keeps run values")

    def test_adding_them_is_refused(
        self, stored: NetworkWarehouse, build_solved_handover: Callable[..., Any]
    ) -> None:
        version_id = stored.get_record(KEY).version.version_id

        with pytest.raises(RunValuesNotKeptError):
            stored.update_run_values(KEY, _added(build_solved_handover), version_id=version_id)

    def test_recording_a_failure_is_refused(self, stored: NetworkWarehouse) -> None:
        version_id = stored.get_record(KEY).version.version_id

        with pytest.raises(RunValuesNotKeptError):
            stored.record_measure_failures(KEY, [OPEX_FAILED], version_id=version_id)


@pytest.mark.usefixtures("needs_series")
class TestABackendThatKeepsThem:
    @pytest.fixture(autouse=True)
    def _only_with_run_values(self, keeps_run_values: bool) -> None:
        if not keeps_run_values:
            pytest.skip("this backend keeps no run values")

    def test_the_version_gains_the_measures_added_and_keeps_those_it_held(
        self, stored: NetworkWarehouse, build_solved_handover: Callable[..., Any]
    ) -> None:
        # Arrange
        info = _solve(stored, build_solved_handover)

        # Act
        stored.update_run_values(KEY, _added(build_solved_handover), version_id=info.version_id)

        # Assert
        assert _read_totals(stored, info.version_id) == {"revenue": 70.0, "supply": 900.0}

    def test_a_measure_the_version_held_keeps_its_values_per_timestep(
        self, stored: NetworkWarehouse, build_solved_handover: Callable[..., Any]
    ) -> None:
        info = _solve(stored, build_solved_handover)

        stored.update_run_values(KEY, _added(build_solved_handover), version_id=info.version_id)

        table = stored.read_run_values(
            KEY,
            RunValuesQuery(names=frozenset({"supply"}), is_over_time=True),
            version_id=info.version_id,
        )
        assert [group.values for group in table.groups] == [(500.0, 400.0)]

    def test_the_version_keeps_its_id(
        self, stored: NetworkWarehouse, build_solved_handover: Callable[..., Any]
    ) -> None:
        info = _solve(stored, build_solved_handover)

        stored.update_run_values(KEY, _added(build_solved_handover), version_id=info.version_id)

        assert stored.get_record(KEY).version.version_id == info.version_id

    def test_the_query_answers_stored_on_the_version_go(
        self, stored: NetworkWarehouse, build_solved_handover: Callable[..., Any]
    ) -> None:
        """A formula that reads a measure answers one thing before the measure is there and
        another after, so a chart would show the earlier numbers for ever."""
        # Arrange
        info = _solve(stored, build_solved_handover)
        _store_an_answer_on(stored, info.version_id)

        # Act
        stored.update_run_values(KEY, _added(build_solved_handover), version_id=info.version_id)

        # Assert
        assert _find_the_answer_on(stored, info.version_id) is None

    def test_an_answer_of_the_values_the_measures_replaced_is_not_stored(
        self, stored: NetworkWarehouse, build_solved_handover: Callable[..., Any]
    ) -> None:
        """A request that read the values before the measures arrived must not store its
        answer after them: nothing is left to drop that answer."""
        # Arrange
        info = _solve(stored, build_solved_handover)
        before = stored.read_run_values_revision(KEY, version_id=info.version_id)
        stored.update_run_values(KEY, _added(build_solved_handover), version_id=info.version_id)

        # Act
        stored.write_query_answers(
            KEY,
            {ANSWER_DIGEST: ANSWER_TEXT},
            version_id=info.version_id,
            expected_run_values=before,
        )

        # Assert
        assert _find_the_answer_on(stored, info.version_id) is None

    def test_an_answer_of_the_values_the_version_holds_now_is_stored(
        self, stored: NetworkWarehouse, build_solved_handover: Callable[..., Any]
    ) -> None:
        # Arrange
        info = _solve(stored, build_solved_handover)
        stored.update_run_values(KEY, _added(build_solved_handover), version_id=info.version_id)
        held = stored.read_run_values_revision(KEY, version_id=info.version_id)

        # Act
        stored.write_query_answers(
            KEY,
            {ANSWER_DIGEST: ANSWER_TEXT},
            version_id=info.version_id,
            expected_run_values=held,
        )

        # Assert
        assert _find_the_answer_on(stored, info.version_id) == ANSWER_TEXT

    def test_a_recorded_failure_keeps_the_query_answers_stored_on_the_version(
        self, stored: NetworkWarehouse, build_solved_handover: Callable[..., Any]
    ) -> None:
        """A failure records that a measure could not be added, so it changes no value a
        formula reads."""
        # Arrange
        info = _solve(stored, build_solved_handover)
        _store_an_answer_on(stored, info.version_id)

        # Act
        stored.record_measure_failures(KEY, [OPEX_FAILED], version_id=info.version_id)

        # Assert
        assert _find_the_answer_on(stored, info.version_id) == ANSWER_TEXT

    def test_a_version_whose_solve_handed_over_none_gains_them(
        self, stored: NetworkWarehouse, build_solved_handover: Callable[..., Any]
    ) -> None:
        info = _solve(stored, build_solved_handover, run_values=None)

        stored.update_run_values(KEY, _added(build_solved_handover), version_id=info.version_id)

        assert stored.list_run_value_names(KEY, version_id=info.version_id) == _measures(
            "revenue", "supply"
        )

    def test_a_measure_computed_with_no_rows_is_listed(
        self, stored: NetworkWarehouse, build_solved_handover: Callable[..., Any]
    ) -> None:
        info = _solve(stored, build_solved_handover)

        stored.update_run_values(
            KEY, _added(build_solved_handover, [], ("opex",)), version_id=info.version_id
        )

        assert stored.list_run_value_names(KEY, version_id=info.version_id) == _measures(
            "opex", "supply"
        )

    def test_adding_the_same_measures_twice_changes_nothing(
        self, stored: NetworkWarehouse, build_solved_handover: Callable[..., Any]
    ) -> None:
        info = _solve(stored, build_solved_handover)
        stored.update_run_values(KEY, _added(build_solved_handover), version_id=info.version_id)

        stored.update_run_values(KEY, _added(build_solved_handover), version_id=info.version_id)

        assert _read_totals(stored, info.version_id) == {"revenue": 70.0, "supply": 900.0}

    def test_an_unknown_version_is_refused(
        self, stored: NetworkWarehouse, build_solved_handover: Callable[..., Any]
    ) -> None:
        with pytest.raises(VersionNotFoundError):
            stored.update_run_values(
                KEY, _added(build_solved_handover), version_id=VersionId("0" * 40)
            )

    def test_a_derived_values_change_carries_them(
        self, stored: NetworkWarehouse, build_solved_handover: Callable[..., Any]
    ) -> None:
        info = _solve(stored, build_solved_handover)
        stored.update_run_values(KEY, _added(build_solved_handover), version_id=info.version_id)

        stored.update(KEY, DerivedValuesChange(()), "replace derived values")

        assert stored.list_run_value_names(KEY) == _measures("revenue", "supply")

    def test_they_follow_the_network_through_a_rename(
        self,
        stored: NetworkWarehouse,
        build_solved_handover: Callable[..., Any],
        renames_networks: bool,
    ) -> None:
        if not renames_networks:
            pytest.skip("this backend renames no network")
        info = _solve(stored, build_solved_handover)
        stored.update_run_values(KEY, _added(build_solved_handover), version_id=info.version_id)

        stored.rename(KEY, "renamed")

        renamed = NetworkKey(project="acme", name="renamed")
        assert stored.list_run_value_names(renamed) == _measures("revenue", "supply")

    def test_they_follow_the_network_through_its_project_s_rename(
        self,
        stored: NetworkWarehouse,
        projects: ProjectWarehouse,
        build_solved_handover: Callable[..., Any],
    ) -> None:
        info = _solve(stored, build_solved_handover)
        stored.update_run_values(KEY, _added(build_solved_handover), version_id=info.version_id)

        projects.rename(KEY.project, "acme-renamed")

        renamed = NetworkKey(project="acme-renamed", name=KEY.name)
        assert stored.list_run_value_names(renamed) == _measures("revenue", "supply")

    def test_a_recorded_failure_is_listed_and_the_version_keeps_its_values_and_id(
        self, stored: NetworkWarehouse, build_solved_handover: Callable[..., Any]
    ) -> None:
        # Arrange
        info = _solve(stored, build_solved_handover)

        # Act
        stored.record_measure_failures(KEY, [OPEX_FAILED], version_id=info.version_id)

        # Assert
        assert stored.list_measure_failures(KEY, version_id=info.version_id) == [OPEX_FAILED]
        assert _read_totals(stored, info.version_id) == {"supply": 900.0}
        assert stored.list_run_value_names(KEY, version_id=info.version_id) == _measures("supply")
        assert stored.get_record(KEY).version.version_id == info.version_id

    def test_a_version_whose_solve_handed_over_none_records_a_failure(
        self, stored: NetworkWarehouse, build_solved_handover: Callable[..., Any]
    ) -> None:
        info = _solve(stored, build_solved_handover, run_values=None)

        stored.record_measure_failures(KEY, [OPEX_FAILED], version_id=info.version_id)

        assert stored.list_measure_failures(KEY, version_id=info.version_id) == [OPEX_FAILED]
        assert stored.list_run_value_names(KEY, version_id=info.version_id) == []

    def test_a_failure_recorded_again_replaces_its_measure_s_and_keeps_the_others(
        self, stored: NetworkWarehouse, build_solved_handover: Callable[..., Any]
    ) -> None:
        # Arrange
        info = _solve(stored, build_solved_handover)
        capex = MeasureFailure("capex", "SolveFailedError: out of memory", "12")
        stored.record_measure_failures(KEY, [OPEX_FAILED, capex], version_id=info.version_id)
        again = MeasureFailure("opex", "KeyError: 'marginal_cost'", "13")

        # Act
        stored.record_measure_failures(KEY, [again], version_id=info.version_id)

        # Assert
        assert stored.list_measure_failures(KEY, version_id=info.version_id) == [capex, again]

    def test_a_measure_added_after_its_failure_is_no_longer_failed(
        self, stored: NetworkWarehouse, build_solved_handover: Callable[..., Any]
    ) -> None:
        # Arrange
        info = _solve(stored, build_solved_handover)
        revenue = MeasureFailure("revenue", "SolveFailedError: out of memory", "12")
        stored.record_measure_failures(KEY, [OPEX_FAILED, revenue], version_id=info.version_id)

        # Act
        stored.update_run_values(KEY, _added(build_solved_handover), version_id=info.version_id)

        # Assert
        assert stored.list_measure_failures(KEY, version_id=info.version_id) == [OPEX_FAILED]
        assert _read_totals(stored, info.version_id) == {"revenue": 70.0, "supply": 900.0}

    def test_recorded_failures_follow_the_network_through_its_project_s_rename(
        self,
        stored: NetworkWarehouse,
        projects: ProjectWarehouse,
        build_solved_handover: Callable[..., Any],
    ) -> None:
        info = _solve(stored, build_solved_handover)
        stored.record_measure_failures(KEY, [OPEX_FAILED], version_id=info.version_id)

        projects.rename(KEY.project, "acme-renamed")

        renamed = NetworkKey(project="acme-renamed", name=KEY.name)
        assert stored.list_measure_failures(renamed) == [OPEX_FAILED]

    def test_recording_a_failure_on_an_unknown_version_is_refused(
        self, stored: NetworkWarehouse
    ) -> None:
        with pytest.raises(VersionNotFoundError):
            stored.record_measure_failures(KEY, [OPEX_FAILED], version_id=VersionId("0" * 40))


class TestAVersionHistory:
    @pytest.fixture(autouse=True)
    def _only_with_history(self, keeps_every_version: bool, keeps_run_values: bool) -> None:
        if not (keeps_every_version and keeps_run_values):
            pytest.skip("this backend keeps one version or no run values")

    def test_an_older_version_gains_them_and_the_current_one_does_not(
        self, stored: NetworkWarehouse, build_solved_handover: Callable[..., Any]
    ) -> None:
        # Arrange
        info = _solve(stored, build_solved_handover)
        stored.update(KEY, None, "an edit", status=NetworkStatus.NOT_RUN)

        # Act
        stored.update_run_values(KEY, _added(build_solved_handover), version_id=info.version_id)

        # Assert
        assert stored.list_run_value_names(KEY, version_id=info.version_id) == _measures(
            "revenue", "supply"
        )
        assert stored.list_run_value_names(KEY) == []


class TestTheRunValuesRevision:
    """Read before any read a stored answer comes from, so a measures write that lands
    after it makes that answer's own write refuse. Every backend answers it, and a backend
    that keeps no run values answers the same text every time."""

    def test_reading_it_for_an_unknown_network_raises(self, stored: NetworkWarehouse) -> None:
        with pytest.raises(NetworkNotFoundError):
            stored.read_run_values_revision(NetworkKey(project=KEY.project, name="absent"))

    def test_reading_it_for_an_unknown_version_raises(self, stored: NetworkWarehouse) -> None:
        with pytest.raises(VersionNotFoundError):
            stored.read_run_values_revision(KEY, version_id=VersionId("unknown-version"))
