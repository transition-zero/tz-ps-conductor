"""On git a version's run values are a tree of one parquet file per ``(kind, name)``, so a
read of one measure extracts that measure alone. A version written before holds one file,
and still answers."""

from __future__ import annotations

from collections.abc import Callable
from pathlib import Path
from typing import Any

import pytest
from tz_ps_datawarehouse import SolveResult
from tz_ps_datawarehouse.adapters.outbound._run_values import (
    RUN_VALUES_DIRECTORY,
    RUN_VALUES_FILE,
    copy_run_values,
    parse_run_value_partition,
)
from tz_ps_datawarehouse.adapters.outbound.git_document_store import _git
from tz_ps_datawarehouse.adapters.outbound.git_document_store.git_json_network_warehouse import (
    GitJsonNetworkWarehouse,
    _build_segments,
)
from tz_ps_datawarehouse.adapters.outbound.git_document_store.git_json_project_warehouse import (
    GitJsonProjectWarehouse,
)
from tz_ps_datawarehouse.adapters.outbound.git_document_store.json_network_warehouse import (
    JsonNetworkWarehouse,
)
from tz_ps_models import (
    ComponentModel,
    GroupedSeries,
    GroupedTime,
    MeasureFailure,
    NetworkKey,
    NetworkModel,
    NetworkStatus,
    ProjectModel,
    QueriedValue,
    QueriedValueKind,
    RunAttempt,
    RunValueGroup,
    RunValueKind,
    RunValueName,
    RunValuesQuery,
    TimeReducedBy,
    ValueQuery,
    ValueTimeQuery,
    VersionId,
)

KEY = NetworkKey(project="acme", name="baseline")

ROWS = [
    ("measure", "supply", "Generator", "gas", "north", None, 900.0),
    ("measure", "supply", "Generator", "gas", "north", 0, 500.0),
    ("measure", "supply", "Generator", "gas", "north", 1, 400.0),
    ("measure", "capex", "Generator", "gas", "north", None, 1000.0),
    ("dual", "cap/limit=a b", None, None, None, None, 3.0),
]

NAMES = [
    RunValueName(RunValueKind.MEASURE, "capex"),
    RunValueName(RunValueKind.MEASURE, "supply"),
    RunValueName(RunValueKind.DUAL, "cap/limit=a b"),
]

SUPPLY = RunValuesQuery(names=frozenset({"supply"}), group_by=())

SUPPLY_TOTAL = (RunValueGroup("supply", (), 900.0, None),)

READS: dict[str, Callable[[GitJsonNetworkWarehouse], object]] = {
    "measures-query": lambda warehouse: warehouse.read_run_values(KEY, SUPPLY).groups,
    "values-query": lambda warehouse: (
        warehouse.read_grouped_values(
            KEY,
            ValueQuery(
                "Generator", QueriedValue(QueriedValueKind.MEASURE, "supply"), ("component",)
            ),
        ).series
    ),
}

ANSWERS: dict[str, object] = {
    "measures-query": SUPPLY_TOTAL,
    "values-query": (GroupedSeries((), (900.0,)),),
}


@pytest.fixture(autouse=True)
def clear_registry(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr("tz_ps_models.framework._frameworks", {})


@pytest.fixture()
def warehouse(tmp_path: Path) -> GitJsonNetworkWarehouse:
    warehouse = GitJsonNetworkWarehouse(tmp_path)
    GitJsonProjectWarehouse(tmp_path, warehouse).create(ProjectModel(name=KEY.project))
    network = NetworkModel(project_name=KEY.project, name=KEY.name, framework_name="pypsa")
    network.add_or_replace(ComponentModel(name="gas", component_type="Generator"))
    warehouse.add(network, "v1")
    return warehouse


def _solve(warehouse: GitJsonNetworkWarehouse, build_solved_handover: Callable[..., Any]) -> Any:
    solved = build_solved_handover(run_values=ROWS, computed_measures=("supply", "capex", "cost"))
    info = warehouse.update(
        KEY,
        SolveResult(RunAttempt(run_id="run-1", attempt_id="job-1"), solved.handover),
        "results",
        parent_version_id=warehouse.get_record(KEY).version.version_id,
    )
    return info, solved


def _list_held_partitions(root: Path, tree_ish: str) -> set[tuple[str, str]]:
    return set(_map_held_partitions(root, tree_ish).values())


def _map_held_partitions(root: Path, tree_ish: str) -> dict[str, tuple[str, str]]:
    return {
        blob_sha: parse_run_value_partition(path)
        for path, blob_sha in _git.list_blobs(root, tree_ish)
        if path.endswith(".parquet")
    }


class TestASolveSRunValues:
    def test_are_held_as_one_file_for_each_kind_and_name(
        self,
        tmp_path: Path,
        warehouse: GitJsonNetworkWarehouse,
        build_solved_handover: Callable[..., Any],
    ) -> None:
        # Act
        info, _ = _solve(warehouse, build_solved_handover)

        # Assert
        assert _list_held_partitions(tmp_path, f"{info.version_id}:{RUN_VALUES_DIRECTORY}") == {
            (name.kind.value, name.name) for name in NAMES
        }

    def test_read_back_whole(
        self, warehouse: GitJsonNetworkWarehouse, build_solved_handover: Callable[..., Any]
    ) -> None:
        # Arrange
        _solve(warehouse, build_solved_handover)

        # Act
        names = warehouse.list_run_value_names(KEY)

        # Assert
        assert names == sorted([*NAMES, RunValueName(RunValueKind.MEASURE, "cost")])

    def test_reach_the_json_mirror_as_one_file(
        self,
        tmp_path: Path,
        warehouse: GitJsonNetworkWarehouse,
        build_solved_handover: Callable[..., Any],
    ) -> None:
        # Arrange
        _solve(warehouse, build_solved_handover)

        # Act
        table = JsonNetworkWarehouse(tmp_path).read_run_values(KEY, SUPPLY)

        # Assert
        assert table.groups == SUPPLY_TOTAL


def _spy_on_extracted(monkeypatch: pytest.MonkeyPatch) -> list[str]:
    """The id of each object extracted, which ``cat-file -p`` takes last."""
    extracted: list[str] = []
    write_git_output = _git.write_git_output

    def record(args: list[str], *, cwd: Path, destination: Path) -> None:
        extracted.append(args[-1])
        write_git_output(args, cwd=cwd, destination=destination)

    monkeypatch.setattr(_git, "write_git_output", record)
    return extracted


@pytest.mark.parametrize("read", READS)
def test_a_read_of_one_measure_extracts_its_partition_alone(
    tmp_path: Path,
    warehouse: GitJsonNetworkWarehouse,
    build_solved_handover: Callable[..., Any],
    monkeypatch: pytest.MonkeyPatch,
    read: str,
) -> None:
    # Arrange
    info, _ = _solve(warehouse, build_solved_handover)
    partitions = _map_held_partitions(tmp_path, f"{info.version_id}:{RUN_VALUES_DIRECTORY}")
    extracted = _spy_on_extracted(monkeypatch)

    # Act
    answered = READS[read](warehouse)

    # Assert
    assert answered == ANSWERS[read]
    assert {partitions[sha] for sha in extracted if sha in partitions} == {("measure", "supply")}


def test_the_names_and_failures_are_read_without_extracting_a_partition(
    tmp_path: Path,
    warehouse: GitJsonNetworkWarehouse,
    build_solved_handover: Callable[..., Any],
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    # Arrange
    info, _ = _solve(warehouse, build_solved_handover)
    failure = MeasureFailure(measure="emissions", reason="boom", application_version="1")
    warehouse.record_measure_failures(KEY, [failure], version_id=info.version_id)
    ref_sha = _git.find_ref_sha(tmp_path, _git.build_run_values_ref(str(info.version_id)))
    assert ref_sha is not None
    partitions = _map_held_partitions(tmp_path, ref_sha)
    extracted = _spy_on_extracted(monkeypatch)

    # Act
    names = warehouse.list_run_value_names(KEY)
    failures = warehouse.list_measure_failures(KEY)

    # Assert
    assert names == sorted([*NAMES, RunValueName(RunValueKind.MEASURE, "cost")])
    assert failures == [failure]
    assert partitions
    assert not partitions.keys() & set(extracted)


def test_a_window_past_the_time_axis_extracts_no_series(
    warehouse: GitJsonNetworkWarehouse, monkeypatch: pytest.MonkeyPatch
) -> None:
    # Arrange
    extracted: list[object] = []
    extract_series = _git.extract_series

    def record(*args: Any, **kwargs: Any) -> Any:
        extracted.append(args)
        return extract_series(*args, **kwargs)

    monkeypatch.setattr(_git, "extract_series", record)
    query = ValueQuery(
        "Generator",
        QueriedValue(QueriedValueKind.ATTRIBUTE, "p_max_pu"),
        ("time",),
        time=ValueTimeQuery(offset=3),
        varies_over_time=True,
    )

    # Act
    grouped = warehouse.read_grouped_values(KEY, query)

    # Assert
    assert grouped.time == GroupedTime(3, 0, TimeReducedBy.MEAN, ())
    assert extracted == []


def test_run_values_added_later_are_held_by_kind_and_name(
    tmp_path: Path,
    warehouse: GitJsonNetworkWarehouse,
    build_solved_handover: Callable[..., Any],
) -> None:
    # Arrange
    version_id = warehouse.get_record(KEY).version.version_id
    added = build_solved_handover(
        run_values=ROWS[:4], computed_measures=("supply", "capex"), prefix="measures/run-1"
    ).handover.run_values

    # Act
    warehouse.update_run_values(KEY, added, version_id=version_id)

    # Assert
    ref_sha = _git.find_ref_sha(tmp_path, _git.build_run_values_ref(str(version_id)))
    assert ref_sha is not None
    assert _list_held_partitions(tmp_path, ref_sha) == {("measure", "supply"), ("measure", "capex")}


class TestAVersionWrittenAsOneFile:
    """A version solved before the partitioning holds ``run_values.parquet`` in its
    commit, and run values added to one before it point their ref at that one file."""

    @staticmethod
    def _write_one_file(root: Path, solved: Any, scratch: Path) -> str:
        path = scratch / RUN_VALUES_FILE
        assert copy_run_values(solved.handover.run_values, path)
        (blob_sha,) = _git.write_objects_from_files(root, [path])
        return blob_sha

    @pytest.fixture()
    def held_in_its_commit(
        self,
        tmp_path: Path,
        warehouse: GitJsonNetworkWarehouse,
        build_solved_handover: Callable[..., Any],
    ) -> GitJsonNetworkWarehouse:
        info, solved = _solve(warehouse, build_solved_handover)
        partitioned = str(info.version_id)
        project, name = _build_segments(KEY)
        entries = [
            entry
            for entry in _git.list_tree_entries(tmp_path, partitioned)
            if entry.name != RUN_VALUES_DIRECTORY
        ]
        blob_sha = self._write_one_file(tmp_path, solved, tmp_path / "scratch")
        entries.append(_git.TreeEntry("100644", "blob", blob_sha, RUN_VALUES_FILE))
        tree = _git.write_tree_from_entries(tmp_path, entries)
        parent = _git.read_commit_metadata(tmp_path, partitioned).parent_sha
        commit = _git.commit_tree(
            tmp_path, tree, parent, "results", "", 3, status=NetworkStatus.SUCCEEDED.value
        )
        _git.update_refs(
            tmp_path,
            [
                _git.RefUpdate(
                    GitJsonNetworkWarehouse.build_network_version_ref(project, name, commit),
                    commit,
                    _git.UNBORN,
                ),
                _git.RefUpdate(
                    GitJsonNetworkWarehouse.build_network_current_ref(project, name),
                    commit,
                    partitioned,
                ),
            ],
        )
        return GitJsonNetworkWarehouse(tmp_path)

    @pytest.fixture()
    def held_under_its_ref(
        self,
        tmp_path: Path,
        warehouse: GitJsonNetworkWarehouse,
        build_solved_handover: Callable[..., Any],
    ) -> GitJsonNetworkWarehouse:
        version_id = warehouse.get_record(KEY).version.version_id
        solved = build_solved_handover(
            run_values=ROWS, computed_measures=("supply", "capex", "cost")
        )
        blob_sha = self._write_one_file(tmp_path, solved, tmp_path / "scratch")
        _git.update_refs(
            tmp_path,
            [_git.RefUpdate(_git.build_run_values_ref(str(version_id)), blob_sha, _git.UNBORN)],
        )
        return GitJsonNetworkWarehouse(tmp_path)

    @pytest.fixture(params=["held_in_its_commit", "held_under_its_ref"])
    def one_file(self, request: pytest.FixtureRequest) -> GitJsonNetworkWarehouse:
        held: GitJsonNetworkWarehouse = request.getfixturevalue(request.param)
        return held

    def test_its_names_are_read(self, one_file: GitJsonNetworkWarehouse) -> None:
        assert one_file.list_run_value_names(KEY) == sorted(
            [*NAMES, RunValueName(RunValueKind.MEASURE, "cost")]
        )

    @pytest.mark.parametrize("read", READS)
    def test_a_read_of_one_measure_answers(
        self, one_file: GitJsonNetworkWarehouse, read: str
    ) -> None:
        assert READS[read](one_file) == ANSWERS[read]

    def test_a_failure_recorded_on_it_keeps_its_values(
        self, one_file: GitJsonNetworkWarehouse
    ) -> None:
        # Arrange
        version_id = VersionId(one_file.get_record(KEY).version.version_id)
        failure = MeasureFailure(measure="emissions", reason="boom", application_version="1")

        # Act
        one_file.record_measure_failures(KEY, [failure], version_id=version_id)

        # Assert
        assert one_file.list_measure_failures(KEY, version_id=version_id) == [failure]
        assert one_file.read_run_values(KEY, SUPPLY).groups == SUPPLY_TOTAL
