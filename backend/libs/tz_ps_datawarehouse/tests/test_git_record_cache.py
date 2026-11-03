from __future__ import annotations

from collections.abc import Callable
from datetime import UTC, datetime
from pathlib import Path
from typing import Any, override

import pytest
from tz_ps_datawarehouse import ConstraintsChange, CorruptRecordError, SolveResult
from tz_ps_datawarehouse.adapters.outbound.git_document_store import _record_cache
from tz_ps_datawarehouse.adapters.outbound.git_document_store.git_json_network_warehouse import (
    GitJsonNetworkWarehouse,
)
from tz_ps_datawarehouse.adapters.outbound.git_document_store.git_json_project_warehouse import (
    GitJsonProjectWarehouse,
)
from tz_ps_models import (
    ComponentModel,
    CopiedFrom,
    CustomConstraint,
    NetworkKey,
    NetworkModel,
    NetworkRecord,
    ProjectModel,
    RunAttempt,
    VersionId,
    VersionInfo,
)

KEY = NetworkKey(project="acme", name="baseline")


class _ParseCountingWarehouse(GitJsonNetworkWarehouse):
    def __init__(self, root: Path) -> None:
        self.parses = 0
        super().__init__(root)

    @override
    def _read_document_at_commit(self, name_segment: str, commit_sha: str) -> dict[str, Any]:
        self.parses += 1
        return super()._read_document_at_commit(name_segment, commit_sha)


def _build_network(objective: float = 12.5) -> NetworkModel:
    network = NetworkModel(
        project_name=KEY.project,
        name=KEY.name,
        framework_name="pypsa",
        description="the base case",
        timesteps=("2030-01-01T00:00:00", "2030-01-01T01:00:00"),
        constraints=(CustomConstraint(name="cap", expression="sum(Generator.p_nom) <= 100"),),
    )
    network.add_or_replace(ComponentModel(name="bus0", component_type="Bus"))
    network.add_or_replace(ComponentModel(name="gas", component_type="Generator"))
    network.add_or_replace(ComponentModel(name="wind", component_type="Generator"))
    network.metadata = {"objective": objective, "solver": "highs", "iterations": 7}
    return network


def _build_warehouse_with_a_project(root: Path) -> GitJsonNetworkWarehouse:
    warehouse = GitJsonNetworkWarehouse(root)
    GitJsonProjectWarehouse(root, warehouse).create(ProjectModel(name=KEY.project))
    return warehouse


def test_a_second_record_read_of_one_version_parses_its_document_once(tmp_path: Path) -> None:
    # Arrange
    _build_warehouse_with_a_project(tmp_path).add(_build_network(), "v1")
    warehouse = _ParseCountingWarehouse(tmp_path)

    # Act
    warehouse.get_record(KEY)
    warehouse.get_record(KEY)

    # Assert
    assert warehouse.parses == 1


def test_a_record_read_after_its_document_read_parses_nothing_more(tmp_path: Path) -> None:
    # Arrange
    _build_warehouse_with_a_project(tmp_path).add(_build_network(), "v1")
    warehouse = _ParseCountingWarehouse(tmp_path)

    # Act
    warehouse.get_document(KEY)
    warehouse.get_record(KEY)

    # Assert
    assert warehouse.parses == 1


def test_a_record_read_after_the_save_that_wrote_it_parses_no_document(tmp_path: Path) -> None:
    # Arrange
    _build_warehouse_with_a_project(tmp_path).add(_build_network(), "v1")
    warehouse = _ParseCountingWarehouse(tmp_path)
    warehouse.update(KEY, _build_network(objective=99.0), "v2")
    warehouse.parses = 0

    # Act
    warehouse.get_record(KEY)

    # Assert
    assert warehouse.parses == 0


def _save_a_first_version(warehouse: GitJsonNetworkWarehouse) -> None:
    warehouse.add(
        _build_network(),
        "v1",
        description="imported from the base case",
        copied_from=CopiedFrom(project="other", network="source", version_id=VersionId("a" * 40)),
        authoring_import_id="import-1",
    )


def _save_a_whole_network(warehouse: GitJsonNetworkWarehouse) -> None:
    first = warehouse.add(_build_network(), "v1")
    warehouse.update(
        KEY,
        _build_network(objective=99.0),
        "v2",
        description="a new objective",
        restored_from=first.version_id,
    )


def _save_a_constraints_change(warehouse: GitJsonNetworkWarehouse) -> None:
    warehouse.add(_build_network(), "v1")
    warehouse.update(
        KEY,
        ConstraintsChange(
            (CustomConstraint(name="floor", expression="sum(Generator.p_nom) >= 1"),)
        ),
        "v2",
    )


def _save_a_runs_results(
    warehouse: GitJsonNetworkWarehouse, build_solved_handover: Callable[..., Any]
) -> None:
    first = warehouse.add(_build_network(), "v1")
    warehouse.update(
        KEY,
        SolveResult(
            RunAttempt(run_id="R1", attempt_id="J1"),
            build_solved_handover(metadata={"objective": 1234.5, "solve_time": 0.25}).handover,
        ),
        "results of R1",
        parent_version_id=first.version_id,
    )


@pytest.mark.parametrize(
    "save",
    [
        pytest.param(lambda warehouse, _: _save_a_first_version(warehouse), id="first-version"),
        pytest.param(lambda warehouse, _: _save_a_whole_network(warehouse), id="whole-network"),
        pytest.param(
            lambda warehouse, _: _save_a_constraints_change(warehouse), id="constraints-change"
        ),
        pytest.param(_save_a_runs_results, id="runs-results"),
    ],
)
def test_the_record_a_save_keeps_equals_the_one_a_new_warehouse_reads(
    tmp_path: Path,
    build_solved_handover: Callable[..., Any],
    save: Callable[[GitJsonNetworkWarehouse, Callable[..., Any]], None],
) -> None:
    # Arrange
    warehouse = _build_warehouse_with_a_project(tmp_path)
    save(warehouse, build_solved_handover)

    # Act
    kept = warehouse.get_record(KEY)

    # Assert
    assert kept == GitJsonNetworkWarehouse(tmp_path).get_record(KEY)


def test_a_saved_version_whose_record_cannot_be_built_is_still_saved(
    tmp_path: Path, build_solved_handover: Callable[..., Any]
) -> None:
    # Arrange
    warehouse = _build_warehouse_with_a_project(tmp_path)
    first = warehouse.add(_build_network(), "v1")
    refused_metadata = build_solved_handover(metadata={"objective": None}).handover

    # Act
    written = warehouse.update(
        KEY,
        SolveResult(RunAttempt(run_id="R1", attempt_id="J1"), refused_metadata),
        "results of R1",
        parent_version_id=first.version_id,
    )

    # Assert
    assert warehouse.list_versions(KEY)[-1] == written
    with pytest.raises(CorruptRecordError):
        warehouse.get_record(KEY)


def test_a_record_past_the_bound_lets_the_least_recently_read_one_go() -> None:
    # Arrange
    written_at = datetime(2030, 1, 1, tzinfo=UTC)
    record = NetworkRecord(
        key=KEY,
        framework_name="pypsa",
        created_at=written_at,
        metadata={},
        version=VersionInfo(
            version_id=VersionId("b" * 40), version_number=1, title="v1", created_at=written_at
        ),
    )
    records = _record_cache.RecordCache()
    commits = [f"{index:040x}" for index in range(_record_cache._CACHED_RECORDS + 1)]
    for commit_sha in commits[:-1]:
        records.set_record(commit_sha, "baseline", record)

    # Act
    records.find_record(commits[0], "baseline")
    records.set_record(commits[-1], "baseline", record)

    # Assert
    held = [
        commit_sha
        for commit_sha in commits
        if records.find_record(commit_sha, "baseline") is not None
    ]
    assert held == [commits[0], *commits[2:]]
