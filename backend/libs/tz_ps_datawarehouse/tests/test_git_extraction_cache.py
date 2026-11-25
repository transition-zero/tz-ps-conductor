"""A partition git extracts for a read is kept on disk under the storage root, keyed by
its object id, so a second read of it extracts nothing."""

from __future__ import annotations

from collections.abc import Callable
from pathlib import Path
from typing import Any

import pytest
from tz_ps_datawarehouse import SolveResult, StorageConfig
from tz_ps_datawarehouse.adapters.outbound.git_document_store import _git
from tz_ps_datawarehouse.adapters.outbound.git_document_store._extraction_cache import (
    ExtractionCache,
)
from tz_ps_datawarehouse.adapters.outbound.git_document_store.git_json_network_warehouse import (
    GitJsonNetworkWarehouse,
)
from tz_ps_datawarehouse.adapters.outbound.git_document_store.git_json_project_warehouse import (
    GitJsonProjectWarehouse,
)
from tz_ps_datawarehouse.backends import get_backend
from tz_ps_datawarehouse.config import (
    DEFAULT_EXTRACTION_CACHE_LIMIT_BYTES,
    DEFAULT_MAX_INLINE_SERIES_LENGTH,
    EXTRACTION_CACHE_DIRECTORY,
)
from tz_ps_models import (
    ComponentModel,
    GroupedSeries,
    NetworkKey,
    NetworkModel,
    ObjectKey,
    Parameter,
    ProjectModel,
    QueriedValue,
    QueriedValueKind,
    RunAttempt,
    RunValuesQuery,
    ValueQuery,
    VersionId,
)
from tz_ps_ports import StoredObject
from tz_ps_testing.in_memory_object_store import InMemoryObjectStore

KEY = NetworkKey(project="acme", name="baseline")

LENGTH = DEFAULT_MAX_INLINE_SERIES_LENGTH + 1
"""One value longer than the limit, so the version keeps its series as parquet."""

TIMESTEPS = tuple(f"t{index}" for index in range(LENGTH))

P_MAX_PU = QueriedValue(QueriedValueKind.ATTRIBUTE, "p_max_pu")

ZOOM = ValueQuery("Generator", P_MAX_PU, ("time", "component"), varies_over_time=True)

ROWS = [
    ("measure", "supply", "Generator", "gas", "north", None, 900.0),
    ("measure", "supply", "Generator", "gas", "north", 0, 500.0),
]

READS: dict[str, Callable[[GitJsonNetworkWarehouse], object]] = {
    "values-query-attribute": lambda warehouse: warehouse.read_grouped_values(KEY, ZOOM),
    "values-query-measure": lambda warehouse: warehouse.read_grouped_values(
        KEY,
        ValueQuery("Generator", QueriedValue(QueriedValueKind.MEASURE, "supply"), ("component",)),
    ),
    "measures-query": lambda warehouse: warehouse.read_run_values(
        KEY, RunValuesQuery(names=frozenset({"supply"}), group_by=())
    ),
    "series-read": lambda warehouse: warehouse.write_input_series(
        KEY, StoredObject(InMemoryObjectStore(), ObjectKey("staged/series.parquet"))
    ),
}


@pytest.fixture(autouse=True)
def clear_registry(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr("tz_ps_models.framework._frameworks", {})


def _build_series(start: float) -> tuple[float, ...]:
    return tuple(start + index for index in range(LENGTH))


def _network(p_max_pu: tuple[float, ...]) -> NetworkModel:
    network = NetworkModel(
        project_name=KEY.project, name=KEY.name, framework_name="pypsa", timesteps=TIMESTEPS
    )
    gas = ComponentModel(name="gas", component_type="Generator")
    gas.set_parameter(
        Parameter(attribute="p_max_pu", values=p_max_pu), capable=frozenset({"p_max_pu"})
    )
    network.add_or_replace(gas)
    return network


def _create(root: Path, cache: ExtractionCache | None = None) -> GitJsonNetworkWarehouse:
    warehouse = GitJsonNetworkWarehouse(root, extraction_cache=cache)
    GitJsonProjectWarehouse(root, warehouse).create(ProjectModel(name=KEY.project))
    return warehouse


def _write_versions(warehouse: GitJsonNetworkWarehouse, count: int) -> list[VersionId]:
    """Each version holds a series unlike the others, so its partition is a blob of its
    own."""
    versions = [warehouse.add(_network(_build_series(0.0)), "v0").version_id]
    for index in range(1, count):
        info = warehouse.update(KEY, _network(_build_series(1000.0 * index)), f"v{index}")
        versions.append(info.version_id)
    return versions


def _spy_on_extractions(monkeypatch: pytest.MonkeyPatch) -> list[Path]:
    extracted: list[Path] = []
    write_git_output = _git.write_git_output

    def record(args: list[str], *, cwd: Path, destination: Path) -> None:
        extracted.append(destination)
        write_git_output(args, cwd=cwd, destination=destination)

    monkeypatch.setattr(_git, "write_git_output", record)
    return extracted


def _read_zoom(warehouse: GitJsonNetworkWarehouse, version_id: VersionId) -> Any:
    return warehouse.read_grouped_values(KEY, ZOOM, version_id=version_id)


def _list_cached(directory: Path) -> dict[Path, int]:
    return {path: path.stat().st_size for path in directory.iterdir()}


@pytest.fixture()
def solved(tmp_path: Path, build_solved_handover: Callable[..., Any]) -> GitJsonNetworkWarehouse:
    warehouse = _create(tmp_path)
    warehouse.add(_network(_build_series(0.0)), "the input the solve reads")
    handover = build_solved_handover(
        {"p": _build_series(5000.0)},
        timesteps=TIMESTEPS,
        run_values=ROWS,
        computed_measures=("supply",),
    ).handover
    warehouse.update(
        KEY,
        SolveResult(RunAttempt(run_id="run-1", attempt_id="job-1"), handover),
        "results",
        parent_version_id=warehouse.get_record(KEY).version.version_id,
    )
    return warehouse


@pytest.mark.parametrize("read", READS)
def test_a_second_read_of_the_same_partition_extracts_nothing(
    solved: GitJsonNetworkWarehouse, monkeypatch: pytest.MonkeyPatch, read: str
) -> None:
    # Arrange
    extracted = _spy_on_extractions(monkeypatch)
    first = READS[read](solved)
    extracted_by_the_first = len(extracted)

    # Act
    second = READS[read](solved)

    # Assert
    assert extracted_by_the_first > 0
    assert len(extracted) == extracted_by_the_first
    assert second == first


def test_a_partition_a_new_version_rewrote_is_read_from_git_not_from_the_old_file(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    # Arrange
    warehouse = _create(tmp_path)
    first, second = _write_versions(warehouse, 2)
    _read_zoom(warehouse, first)
    extracted = _spy_on_extractions(monkeypatch)

    # Act
    grouped = _read_zoom(warehouse, second)

    # Assert
    assert len(extracted) == 1
    assert grouped.series == (GroupedSeries((0,), _build_series(1000.0)),)


class TestTheCacheOverItsLimit:
    """Three partitions of about one size, under a limit that holds any two of them."""

    @pytest.fixture()
    def sizes(self, tmp_path: Path) -> tuple[list[VersionId], int]:
        unbounded = tmp_path / "unbounded"
        warehouse = _create(
            tmp_path, ExtractionCache(unbounded, DEFAULT_EXTRACTION_CACHE_LIMIT_BYTES)
        )
        versions = _write_versions(warehouse, 3)
        for version_id in versions:
            _read_zoom(warehouse, version_id)
        return versions, sum(_list_cached(unbounded).values()) - 1

    def test_evicts_the_least_recently_read(
        self, tmp_path: Path, sizes: tuple[list[VersionId], int], monkeypatch: pytest.MonkeyPatch
    ) -> None:
        # Arrange
        (first, second, third), limit = sizes
        directory = tmp_path / "bounded"
        warehouse = GitJsonNetworkWarehouse(
            tmp_path, extraction_cache=ExtractionCache(directory, limit)
        )
        for version_id in (first, second, first):
            _read_zoom(warehouse, version_id)

        # Act
        _read_zoom(warehouse, third)

        # Assert
        assert sum(_list_cached(directory).values()) <= limit
        extracted = _spy_on_extractions(monkeypatch)
        _read_zoom(warehouse, first)
        assert len(extracted) == 0
        _read_zoom(warehouse, second)
        assert len(extracted) == 1

    def test_skips_a_file_it_cannot_remove_and_evicts_the_next(
        self, tmp_path: Path, sizes: tuple[list[VersionId], int], monkeypatch: pytest.MonkeyPatch
    ) -> None:
        """Windows refuses to remove a file another reader holds open."""
        # Arrange
        (first, second, third), limit = sizes
        directory = tmp_path / "bounded"
        warehouse = GitJsonNetworkWarehouse(
            tmp_path, extraction_cache=ExtractionCache(directory, limit)
        )
        _read_zoom(warehouse, first)
        (held,) = _list_cached(directory)
        unlink = Path.unlink

        def refuse_the_held(path: Path, missing_ok: bool = False) -> None:
            if path == held:
                raise PermissionError(path)
            unlink(path, missing_ok=missing_ok)

        monkeypatch.setattr(Path, "unlink", refuse_the_held)
        _read_zoom(warehouse, second)

        # Act
        _read_zoom(warehouse, third)

        # Assert
        assert held.exists()
        assert sum(_list_cached(directory).values()) <= limit
        extracted = _spy_on_extractions(monkeypatch)
        _read_zoom(warehouse, second)
        assert len(extracted) == 1


def test_a_partial_file_a_stopped_extraction_left_is_never_read(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    # Arrange
    warehouse = _create(tmp_path)
    (version_id,) = _write_versions(warehouse, 1)
    write_git_output = _git.write_git_output

    def stop_half_way(args: list[str], *, cwd: Path, destination: Path) -> None:
        write_git_output(args, cwd=cwd, destination=destination)
        written = destination.read_bytes()
        destination.write_bytes(written[: len(written) // 2])
        raise RuntimeError("stopped")

    with monkeypatch.context() as stopping:
        stopping.setattr(_git, "write_git_output", stop_half_way)
        with pytest.raises(RuntimeError, match="stopped"):
            _read_zoom(warehouse, version_id)
    extracted = _spy_on_extractions(monkeypatch)

    # Act
    grouped = _read_zoom(warehouse, version_id)

    # Assert
    assert len(extracted) == 1
    assert grouped.series == (GroupedSeries((0,), _build_series(0.0)),)


def test_the_git_backend_keeps_the_cache_under_the_root_within_the_configured_limit(
    tmp_path: Path,
) -> None:
    # Arrange
    storage = StorageConfig(root_path=str(tmp_path), extraction_cache_limit_bytes=0)
    networks = get_backend(storage.warehouse_kind).build_warehouse(storage).networks
    assert isinstance(networks, GitJsonNetworkWarehouse)
    GitJsonProjectWarehouse(tmp_path, networks).create(ProjectModel(name=KEY.project))
    (version_id,) = _write_versions(networks, 1)

    # Act
    _read_zoom(networks, version_id)

    # Assert
    assert (tmp_path / EXTRACTION_CACHE_DIRECTORY).is_dir()
    assert _list_cached(tmp_path / EXTRACTION_CACHE_DIRECTORY) == {}


def test_the_limit_defaults_to_two_gibibytes() -> None:
    assert StorageConfig().extraction_cache_limit_bytes == 2 * 1024**3
