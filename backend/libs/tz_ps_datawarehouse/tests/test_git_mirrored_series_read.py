"""Which of the two places a git series read takes its numbers from.

The git adapter keeps the current version on the filesystem as well as in a commit, so a
read of that version can open the parquet where it sits. Each test here refuses every
git extract, so a read that answers took the mirror and a read that raises took git.
"""

from __future__ import annotations

from pathlib import Path
from typing import Any, NoReturn

import duckdb
import pytest
from tz_ps_datawarehouse.adapters.outbound.git_document_store import _git
from tz_ps_datawarehouse.adapters.outbound.git_document_store._paths import (
    build_network_record_path,
)
from tz_ps_datawarehouse.adapters.outbound.git_document_store.git_json_network_warehouse import (
    GitJsonNetworkWarehouse,
)
from tz_ps_datawarehouse.adapters.outbound.git_document_store.git_json_project_warehouse import (
    GitJsonProjectWarehouse,
)
from tz_ps_duckdb_filesystem import SERIES_URL, StoredObjectFileSystem
from tz_ps_models import (
    ComponentModel,
    NetworkKey,
    NetworkModel,
    ObjectKey,
    Parameter,
    ProjectModel,
    SeriesAggregate,
    SeriesIdentity,
    VersionInfo,
)
from tz_ps_ports import StoredObject
from tz_ps_testing.in_memory_object_store import InMemoryObjectStore

KEY = NetworkKey(project="acme", name="baseline")

GAS_P_MAX = SeriesIdentity("Generator", "gas", "p_max_pu")

_VALUES = (0.1, 0.25, 0.5)

_HELD_APART = 1
"""An inline limit of one value, so this short series is in parquet and the mirror holds
a partition to read."""


class _ExtractRefused(Exception):
    pass


def _refuse_every_extract(patch: pytest.MonkeyPatch) -> None:
    def _refuse(*arguments: Any, **keywords: Any) -> NoReturn:
        raise _ExtractRefused

    patch.setattr(_git, "extract_series", _refuse)


def _build_network() -> NetworkModel:
    network = NetworkModel(
        project_name=KEY.project,
        name=KEY.name,
        framework_name="pypsa",
        timesteps=tuple(f"t{index}" for index in range(len(_VALUES))),
    )
    component = ComponentModel(name="gas", component_type="Generator")
    component.set_parameter(
        Parameter(attribute="p_max_pu", values=_VALUES), capable=frozenset({"p_max_pu"})
    )
    network.add_or_replace(component)
    return network


def _build_warehouse_holding_a_series(root: Path) -> tuple[GitJsonNetworkWarehouse, VersionInfo]:
    warehouse = GitJsonNetworkWarehouse(root, _HELD_APART)
    GitJsonProjectWarehouse(root, warehouse).create(ProjectModel(name=KEY.project))
    return warehouse, warehouse.add(_build_network(), "create network")


def _build_target() -> StoredObject:
    return StoredObject(InMemoryObjectStore(), ObjectKey("export/series.parquet"))


def _read_series(target: StoredObject) -> dict[SeriesIdentity, list[float]]:
    with duckdb.connect() as connection:
        connection.register_filesystem(StoredObjectFileSystem(series=target))
        rows = connection.execute(
            f"SELECT component_type, component_name, attribute, value FROM "
            f"read_parquet('{SERIES_URL}') ORDER BY timestep_index"
        ).fetchall()
    found: dict[SeriesIdentity, list[float]] = {}
    for component_type, component_name, attribute, value in rows:
        found.setdefault(SeriesIdentity(component_type, component_name, attribute), []).append(
            float(value)
        )
    return found


def _touch_the_mirror(root: Path) -> None:
    """A write the adapter did not make, which is what the publish marker's mtime
    catches."""
    path = build_network_record_path(root, KEY.project, KEY.name)
    path.write_text(path.read_text(encoding="utf-8"), encoding="utf-8")


def test_a_read_of_the_current_version_runs_no_git_extract(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    # Arrange
    warehouse, _ = _build_warehouse_holding_a_series(tmp_path)
    target = _build_target()
    _refuse_every_extract(monkeypatch)

    # Act
    warehouse.write_input_series(KEY, target)

    # Assert
    assert _read_series(target) == {GAS_P_MAX: list(_VALUES)}


def test_an_aggregate_read_of_the_current_version_runs_no_git_extract(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    # Arrange
    warehouse, _ = _build_warehouse_holding_a_series(tmp_path)
    _refuse_every_extract(monkeypatch)

    # Act
    found = warehouse.read_series_aggregates(KEY, [SeriesAggregate.MEAN])

    # Assert
    assert found.aggregates == {GAS_P_MAX: {SeriesAggregate.MEAN: pytest.approx(0.2833333)}}


def test_a_read_of_an_earlier_version_extracts_it_from_git(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    # Arrange
    warehouse, first = _build_warehouse_holding_a_series(tmp_path)
    warehouse.update(KEY, _build_network(), "an edit of its own")
    _refuse_every_extract(monkeypatch)

    # Act and assert
    with pytest.raises(_ExtractRefused):
        warehouse.write_input_series(KEY, _build_target(), version_id=first.version_id)


def test_a_read_whose_mirror_was_edited_extracts_it_from_git(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    # Arrange
    warehouse, _ = _build_warehouse_holding_a_series(tmp_path)
    _touch_the_mirror(tmp_path)
    _refuse_every_extract(monkeypatch)

    # Act and assert
    with pytest.raises(_ExtractRefused):
        warehouse.write_input_series(KEY, _build_target())


def test_a_read_whose_mirror_was_edited_still_answers_the_commits_series(tmp_path: Path) -> None:
    # Arrange
    warehouse, _ = _build_warehouse_holding_a_series(tmp_path)
    _touch_the_mirror(tmp_path)
    target = _build_target()

    # Act
    warehouse.write_input_series(KEY, target)

    # Assert
    assert _read_series(target) == {GAS_P_MAX: list(_VALUES)}
