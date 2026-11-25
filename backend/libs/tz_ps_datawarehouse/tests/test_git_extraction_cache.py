"""A partition git extracts for a read is kept on disk under the storage root, keyed by
its object id, so a second read of it extracts nothing."""

from __future__ import annotations

import errno
import os
import shutil
import subprocess
import sys
import time
from collections.abc import Callable
from pathlib import Path
from typing import Any

import pytest
from tz_ps_datawarehouse import SolveResult, StorageConfig
from tz_ps_datawarehouse.adapters.outbound import _grouped_values
from tz_ps_datawarehouse.adapters.outbound.git_document_store import _extraction_cache, _git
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
from tz_ps_datawarehouse.errors import QueryTooLargeError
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
    "series-read": lambda warehouse: _write_series(warehouse.write_input_series),
}


def _write_series(write: Callable[[NetworkKey, StoredObject], object]) -> tuple[object, bytes]:
    store = InMemoryObjectStore()
    key = ObjectKey("staged/series.parquet")
    record = write(KEY, StoredObject(store, key))
    return record, store.open_for_read_seekable(key).read()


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
    """The files the cache holds, not the scratch folders of reads."""
    return {path: path.stat().st_size for path in directory.iterdir() if path.is_file()}


def _stop_half_way(write_git_output: Callable[..., None]) -> Callable[..., None]:
    def stop(args: list[str], *, cwd: Path, destination: Path) -> None:
        write_git_output(args, cwd=cwd, destination=destination)
        written = destination.read_bytes()
        destination.write_bytes(written[: len(written) // 2])
        raise RuntimeError("stopped")

    return stop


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

    def test_is_trimmed_to_a_lower_limit_when_reopened(
        self, tmp_path: Path, sizes: tuple[list[VersionId], int]
    ) -> None:
        # Arrange
        _, limit = sizes
        populated = tmp_path / "unbounded"

        # Act
        GitJsonNetworkWarehouse(tmp_path, extraction_cache=ExtractionCache(populated, limit))

        # Assert
        assert sum(_list_cached(populated).values()) <= limit


def test_a_read_that_evicts_never_removes_a_file_another_read_is_writing(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Two warehouses over one cache directory stand for two processes, under a limit
    that holds nothing, so every extraction evicts all it can."""
    # Arrange
    shared = tmp_path / "shared"
    writer = _create(tmp_path, ExtractionCache(shared, 1))
    first, second = _write_versions(writer, 2)
    evictor = GitJsonNetworkWarehouse(tmp_path, extraction_cache=ExtractionCache(shared, 1))
    write_git_output = _git.write_git_output
    evicted: list[Any] = []

    def read_another_once_written(args: list[str], *, cwd: Path, destination: Path) -> None:
        write_git_output(args, cwd=cwd, destination=destination)
        if not evicted:
            evicted.append(None)
            evicted.append(_read_zoom(evictor, second))

    monkeypatch.setattr(_git, "write_git_output", read_another_once_written)

    # Act
    grouped = _read_zoom(writer, first)

    # Assert
    assert grouped.series == (GroupedSeries((0,), _build_series(0.0)),)
    assert evicted[1].series == (GroupedSeries((0,), _build_series(1000.0)),)


_STOP_MID_READ = """
import os, sys
from pathlib import Path
from tz_ps_datawarehouse.adapters.outbound.git_document_store._extraction_cache import (
    ExtractionCache,
)
opened = ExtractionCache(Path(sys.argv[1]), 0).open_scratch()
scratch = Path(opened.__enter__())
os.link(sys.argv[2], scratch / "held.parquet")
print(scratch, flush=True)
os._exit(0)
"""


def _create_with_one_read(tmp_path: Path) -> tuple[GitJsonNetworkWarehouse, Path, list[VersionId]]:
    directory = tmp_path / "cache"
    warehouse = _create(tmp_path, ExtractionCache(directory, DEFAULT_EXTRACTION_CACHE_LIMIT_BYTES))
    versions = _write_versions(warehouse, 2)
    _read_zoom(warehouse, versions[0])
    return warehouse, directory, versions


def test_a_scratch_a_stopped_process_left_is_removed_by_the_next_read_even_a_hit(
    tmp_path: Path,
) -> None:
    """A scratch folder holds hard links, which keep an evicted file on disk."""
    # Arrange
    warehouse, directory, (first, _) = _create_with_one_read(tmp_path)
    (cached,) = _list_cached(directory)
    stopped = subprocess.run(
        [sys.executable, "-c", _STOP_MID_READ, str(directory), str(cached)],
        capture_output=True,
        check=True,
        text=True,
    )
    left = Path(stopped.stdout.strip())
    assert (left / "held.parquet").exists()

    # Act
    _read_zoom(warehouse, first)

    # Assert
    assert not left.exists()


def test_a_live_read_s_scratch_is_kept_however_old_it_looks(tmp_path: Path) -> None:
    """Its clock may have jumped."""
    # Arrange
    warehouse, directory, (_, second) = _create_with_one_read(tmp_path)
    (cached,) = _list_cached(directory)
    cache = ExtractionCache(directory, DEFAULT_EXTRACTION_CACHE_LIMIT_BYTES)
    with cache.open_scratch() as scratch:
        held = Path(scratch) / "held.parquet"
        os.link(cached, held)
        two_days_ago = time.time_ns() - 2 * 24 * 3600 * 10**9
        os.utime(scratch, ns=(two_days_ago, two_days_ago))

        # Act
        _read_zoom(warehouse, second)

        # Assert
        assert held.exists()


def test_a_read_ends_whole_when_its_scratch_cannot_be_removed_and_a_later_read_sweeps_it(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Windows refuses to remove a hard link while another read holds its file open."""
    # Arrange
    warehouse, directory, (first, _) = _create_with_one_read(tmp_path)
    unlink = os.unlink

    def refuse_a_partition(path: Any, *args: Any, **kwargs: Any) -> None:
        if str(path).endswith(".parquet"):
            raise PermissionError(path)
        unlink(path, *args, **kwargs)

    with monkeypatch.context() as refusing:
        refusing.setattr(os, "unlink", refuse_a_partition)

        # Act
        grouped = _read_zoom(warehouse, first)

    _read_zoom(warehouse, first)

    # Assert
    assert grouped.series == (GroupedSeries((0,), _build_series(0.0)),)
    assert [path for path in directory.iterdir() if path.is_dir()] == []


@pytest.mark.parametrize("removal", ["finished", "under-way-on-windows"])
def test_a_read_ends_whole_and_trims_the_cache_when_another_sweep_removes_its_scratch(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, removal: str
) -> None:
    """A read lets its lock go before its own cleanup, so a sweep can take the folder.
    Windows denies access to a folder while it is being deleted."""
    # Arrange
    _, directory, (_, second) = _create_with_one_read(tmp_path)
    limit = max(_list_cached(directory).values())
    warehouse = GitJsonNetworkWarehouse(
        tmp_path, extraction_cache=ExtractionCache(directory, limit)
    )
    iterdir = Path.iterdir

    def remove_the_scratch_first(path: Path) -> Any:
        if path.parent == directory:
            if removal == "under-way-on-windows":
                raise PermissionError(path)
            shutil.rmtree(path, ignore_errors=True)
        return iterdir(path)

    monkeypatch.setattr(Path, "iterdir", remove_the_scratch_first)

    # Act
    grouped = _read_zoom(warehouse, second)

    # Assert
    assert grouped.series == (GroupedSeries((0,), _build_series(1000.0)),)
    assert sum(_list_cached(directory).values()) <= limit


SWEEP_FAULTS = ["listing-the-cache", "locking-a-stopped-read-s-folder"]


def _fail_the_sweep(monkeypatch: pytest.MonkeyPatch, directory: Path, fault: str) -> None:
    if fault == "listing-the-cache":
        iterdir = Path.iterdir

        def deny(path: Path) -> Any:
            if path == directory:
                raise PermissionError(path)
            return iterdir(path)

        monkeypatch.setattr(Path, "iterdir", deny)
        return
    stopped = directory / "stopped"
    stopped.mkdir()
    (stopped / ".lock").write_bytes(b"1")
    mark_held = _extraction_cache._mark_held

    def refuse_to_try(file: Any, *, wait: bool) -> bool:
        if not wait:
            raise OSError(errno.ENOLCK, "No locks available")
        return mark_held(file, wait=wait)

    monkeypatch.setattr(_extraction_cache, "_mark_held", refuse_to_try)


@pytest.mark.parametrize("fault", SWEEP_FAULTS)
def test_a_sweep_that_fails_keeps_the_read_s_answer(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, fault: str
) -> None:
    # Arrange
    warehouse, directory, (first, _) = _create_with_one_read(tmp_path)
    _fail_the_sweep(monkeypatch, directory, fault)

    # Act
    grouped = _read_zoom(warehouse, first)

    # Assert
    assert grouped.series == (GroupedSeries((0,), _build_series(0.0)),)


@pytest.mark.parametrize("fault", SWEEP_FAULTS)
def test_a_sweep_that_fails_keeps_the_read_s_refusal(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, fault: str
) -> None:
    # Arrange
    warehouse, directory, (first, _) = _create_with_one_read(tmp_path)
    _fail_the_sweep(monkeypatch, directory, fault)
    monkeypatch.setattr(_grouped_values, "MAX_ANSWER_NUMBERS", 1)

    # Act, Assert
    with pytest.raises(QueryTooLargeError):
        _read_zoom(warehouse, first)


def test_a_read_that_cannot_open_its_lock_leaves_no_folder(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    # Arrange
    warehouse, directory, (first, _) = _create_with_one_read(tmp_path)
    open_path = Path.open

    def refuse_the_lock(path: Path, *args: Any, **kwargs: Any) -> Any:
        if path.name == ".lock":
            raise OSError(errno.EMFILE, "Too many open files")
        return open_path(path, *args, **kwargs)

    monkeypatch.setattr(Path, "open", refuse_the_lock)

    # Act
    with pytest.raises(OSError, match="Too many open files"):
        _read_zoom(warehouse, first)

    # Assert
    assert [path for path in directory.iterdir() if path.is_dir()] == []


def test_a_partition_reaches_the_disk_before_the_cache_publishes_it(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    # Arrange
    directory = tmp_path / "cache"
    warehouse = _create(tmp_path, ExtractionCache(directory, DEFAULT_EXTRACTION_CACHE_LIMIT_BYTES))
    (version_id,) = _write_versions(warehouse, 1)
    synced: set[int] = set()
    unsynced: list[Path] = []
    fsync, link = os.fsync, os.link

    def record_the_sync(descriptor: int) -> None:
        synced.add(os.fstat(descriptor).st_ino)
        fsync(descriptor)

    def check_the_sync(source: Any, destination: Any, *args: Any, **kwargs: Any) -> None:
        if Path(destination).parent == directory and os.stat(source).st_ino not in synced:
            unsynced.append(Path(destination))
        link(source, destination, *args, **kwargs)

    monkeypatch.setattr(os, "fsync", record_the_sync)
    monkeypatch.setattr(os, "link", check_the_sync)

    # Act
    _read_zoom(warehouse, version_id)

    # Assert
    assert _list_cached(directory)
    assert unsynced == []


def test_two_refused_queries_leave_the_cache_within_its_limit(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    # Arrange
    unbounded, directory, versions = _create_with_one_read(tmp_path)
    _read_zoom(unbounded, versions[1])
    limit = max(_list_cached(directory).values())
    bounded = tmp_path / "bounded"
    warehouse = GitJsonNetworkWarehouse(tmp_path, extraction_cache=ExtractionCache(bounded, limit))
    monkeypatch.setattr(_grouped_values, "MAX_ANSWER_NUMBERS", 1)

    # Act
    for version_id in versions:
        with pytest.raises(QueryTooLargeError):
            _read_zoom(warehouse, version_id)

    # Assert
    assert sum(_list_cached(bounded).values()) <= limit


@pytest.mark.parametrize("refused", ["utime", "link"])
def test_a_held_file_the_os_refuses_is_read_from_git(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, refused: str
) -> None:
    """Windows answers an access error for a file another process is deleting."""
    # Arrange
    warehouse, directory, (first, _) = _create_with_one_read(tmp_path)
    (cached,) = _list_cached(directory)
    allowed = getattr(os, refused)

    def refuse_the_held(path: Any, *args: Any, **kwargs: Any) -> Any:
        if Path(path) == cached:
            raise PermissionError(path)
        return allowed(path, *args, **kwargs)

    monkeypatch.setattr(os, refused, refuse_the_held)
    extracted = _spy_on_extractions(monkeypatch)

    # Act
    grouped = _read_zoom(warehouse, first)

    # Assert
    assert grouped.series == (GroupedSeries((0,), _build_series(0.0)),)
    assert len(extracted) == 1


def test_a_file_the_sweep_cannot_stat_is_skipped(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    # Arrange
    warehouse, directory, (_, second) = _create_with_one_read(tmp_path)
    (cached,) = _list_cached(directory)
    stat = Path.stat

    def refuse_the_held(path: Path, *args: Any, **kwargs: Any) -> os.stat_result:
        if path == cached:
            raise PermissionError(path)
        return stat(path, *args, **kwargs)

    monkeypatch.setattr(Path, "stat", refuse_the_held)

    # Act
    grouped = _read_zoom(warehouse, second)

    # Assert
    assert grouped.series == (GroupedSeries((0,), _build_series(1000.0)),)


def test_a_read_of_several_partitions_sweeps_the_cache_once(
    solved: GitJsonNetworkWarehouse, monkeypatch: pytest.MonkeyPatch
) -> None:
    # Arrange
    sweeps: list[None] = []
    sweep = ExtractionCache.discard_least_recent

    def count(cache: ExtractionCache) -> None:
        sweeps.append(None)
        sweep(cache)

    monkeypatch.setattr(ExtractionCache, "discard_least_recent", count)
    extracted = _spy_on_extractions(monkeypatch)

    # Act
    READS["series-read"](solved)

    # Assert
    assert len(extracted) > 1
    assert len(sweeps) == 1


def test_a_partition_over_the_limit_is_read_but_not_kept_and_evicts_nothing(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    # Arrange
    directory = tmp_path / "cache"
    warehouse = _create(tmp_path, ExtractionCache(directory, DEFAULT_EXTRACTION_CACHE_LIMIT_BYTES))
    constant = (0.5,) * LENGTH
    small = warehouse.add(_network(constant), "small").version_id
    large = warehouse.update(KEY, _network(_build_series(0.0)), "large").version_id
    _read_zoom(warehouse, small)
    (held,) = _list_cached(directory).items()
    bounded = GitJsonNetworkWarehouse(
        tmp_path, extraction_cache=ExtractionCache(directory, held[1])
    )

    # Act
    grouped = _read_zoom(bounded, large)

    # Assert
    assert grouped.series == (GroupedSeries((0,), _build_series(0.0)),)
    assert _list_cached(directory) == dict([held])
    extracted = _spy_on_extractions(monkeypatch)
    _read_zoom(bounded, small)
    assert len(extracted) == 0


def test_a_partial_file_a_stopped_extraction_left_is_never_read(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    # Arrange
    warehouse = _create(tmp_path)
    (version_id,) = _write_versions(warehouse, 1)

    with monkeypatch.context() as stopping:
        stopping.setattr(_git, "write_git_output", _stop_half_way(_git.write_git_output))
        with pytest.raises(RuntimeError, match="stopped"):
            _read_zoom(warehouse, version_id)
    extracted = _spy_on_extractions(monkeypatch)

    # Act
    grouped = _read_zoom(warehouse, version_id)

    # Assert
    assert len(extracted) == 1
    assert grouped.series == (GroupedSeries((0,), _build_series(0.0)),)


def test_a_stopped_write_keeps_nothing_in_the_cache(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    # Arrange
    directory = tmp_path / "cache"
    warehouse = _create(tmp_path, ExtractionCache(directory, DEFAULT_EXTRACTION_CACHE_LIMIT_BYTES))
    (version_id,) = _write_versions(warehouse, 1)
    monkeypatch.setattr(_git, "write_git_output", _stop_half_way(_git.write_git_output))

    # Act
    with pytest.raises(RuntimeError, match="stopped"):
        _read_zoom(warehouse, version_id)

    # Assert
    assert list(directory.iterdir()) == []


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
