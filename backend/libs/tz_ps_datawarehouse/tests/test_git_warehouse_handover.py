"""The git adapter's handover operations, its read of the input series and how it stores
a partition.

A version's parquet is a set of blobs in a commit, not a directory, so this adapter
unpacks a commit before any of these operations can read it. What that unpacking must
never do is make a Python object of a number, or unpack a partition the operation does
not copy from.

The framework here declares two output attributes and two input attributes, which is the
only thing the warehouse needs to tell a parent version's results from its inputs.
"""

from __future__ import annotations

import os
import stat
import subprocess
from collections.abc import Callable
from pathlib import Path
from typing import Any

import pytest
from tz_ps_datawarehouse import SolveResult
from tz_ps_datawarehouse.adapters.outbound._handover_codec import read_topology
from tz_ps_datawarehouse.adapters.outbound._series_codec import ParquetSeriesReader
from tz_ps_datawarehouse.adapters.outbound.git_document_store import (
    _git,
    _mirrored_series,
    _selected_series,
    git_json_network_warehouse,
)
from tz_ps_datawarehouse.adapters.outbound.git_document_store._paths import (
    build_network_record_path,
)
from tz_ps_datawarehouse.adapters.outbound.git_document_store.git_json_network_warehouse import (
    GitJsonNetworkWarehouse,
)
from tz_ps_datawarehouse.adapters.outbound.git_document_store.git_json_project_warehouse import (
    GitJsonProjectWarehouse,
)
from tz_ps_datawarehouse.adapters.outbound.git_document_store.json_network_warehouse import (
    JsonNetworkWarehouse,
)
from tz_ps_datawarehouse.config import DEFAULT_MAX_INLINE_SERIES_LENGTH
from tz_ps_datawarehouse.duckdb_limits import DuckdbLimits
from tz_ps_datawarehouse.errors import GitCommandError, NetworkNotFoundError, VersionNotFoundError
from tz_ps_duckdb_filesystem import SERIES_URL, StoredObjectFileSystem
from tz_ps_models import (
    ComponentModel,
    ComponentType,
    Framework,
    HeldSeries,
    NetworkKey,
    NetworkModel,
    ObjectKey,
    Parameter,
    ParameterType,
    ProjectModel,
    RunAttempt,
    SeriesIdentity,
    SeriesSelection,
    SeriesSupport,
    ValueType,
    VersionId,
    VersionInfo,
)
from tz_ps_models.expressions import AttributeKind
from tz_ps_ports import NetworkHandover, StoredObject
from tz_ps_testing.in_memory_object_store import InMemoryObjectStore

FRAMEWORK = "git_solving_fw"

KEY = NetworkKey(project="acme", name="baseline")

RUN = "run-1"

ATTEMPT = "job-1"

CAPABLE = frozenset({"p", "p_max_pu", "p_min_pu"})

LONG = tuple(float(index + 1) for index in range(DEFAULT_MAX_INLINE_SERIES_LENGTH + 1))
"""One value longer than the limit, so the version keeps this series as parquet. Never
zero: the limit is 0, and a multiple of ``(0.0,)`` is the same partition, which git keeps
as one blob."""


def _parameter_type(name: str, *, is_output: bool) -> ParameterType:
    return ParameterType(
        name=name,
        framework_name=FRAMEWORK,
        value_type=ValueType.FLOAT,
        series_support=SeriesSupport.OPTIONAL,
        display_name=name,
        is_output_field=is_output,
        kind=AttributeKind.RESULT if is_output else AttributeKind.INPUT,
    )


class _SolvingFramework(Framework):
    @property
    def name(self) -> str:
        return FRAMEWORK

    @property
    def component_types(self) -> tuple[ComponentType, ...]:
        return (
            ComponentType(
                name="generator",
                framework_name=FRAMEWORK,
                url_token="generators",
                parameter_types=(
                    _parameter_type("p", is_output=True),
                    _parameter_type("q", is_output=True),
                    _parameter_type("p_max_pu", is_output=False),
                    _parameter_type("p_min_pu", is_output=False),
                ),
            ),
        )

    def build_component(self, data: dict[str, Any]) -> ComponentModel:
        return ComponentModel(**data)

    def import_network(self, network: Any, *, name: str | None = None) -> NetworkModel:
        raise NotImplementedError


@pytest.fixture()
def framework() -> Framework:
    return Framework.register(_SolvingFramework())


@pytest.fixture()
def networks(tmp_path: Path) -> GitJsonNetworkWarehouse:
    return GitJsonNetworkWarehouse(tmp_path)


@pytest.fixture()
def stored(networks: GitJsonNetworkWarehouse, tmp_path: Path) -> GitJsonNetworkWarehouse:
    GitJsonProjectWarehouse(tmp_path, networks).create(ProjectModel(name=KEY.project))
    networks.add(_input_network(), "create network")
    return networks


def _input_network(
    inputs: tuple[float, ...] = (0.1, 0.2), minimums: tuple[float, ...] | None = None
) -> NetworkModel:
    network = NetworkModel(
        project_name=KEY.project,
        name=KEY.name,
        framework_name=FRAMEWORK,
        timesteps=tuple(f"t{index}" for index in range(len(inputs))),
    )
    generator = ComponentModel(name="gas", component_type="generator")
    network.add_or_replace(generator)
    generator.set_parameter(Parameter(attribute="p_max_pu", values=inputs), capable=CAPABLE)
    if minimums is not None:
        generator.set_parameter(Parameter(attribute="p_min_pu", values=minimums), capable=CAPABLE)
    return network


def _handover(
    store: InMemoryObjectStore, prefix: str = "handover/job-1/0/input"
) -> NetworkHandover:
    return NetworkHandover(
        store,
        topology=ObjectKey(f"{prefix}/topology.json"),
        series=ObjectKey(f"{prefix}/series.parquet"),
    )


def _fail_once_the_topology_is_written(monkeypatch: pytest.MonkeyPatch) -> None:
    """Both places the handover is written from call ``write_both_objects`` under their
    own module's name, so a patch of one of the two reaches only one of them."""

    def _fail(written: NetworkHandover, *args: Any, **kwargs: Any) -> None:
        with written.open_topology_for_write() as stream:
            stream.write(b'{"half": "a document"}')
        raise RuntimeError("the disk went away")

    for module in (git_json_network_warehouse, _mirrored_series):
        monkeypatch.setattr(module, "write_both_objects", _fail)


def _handover_values(handover: NetworkHandover) -> list[float]:
    import duckdb

    with duckdb.connect() as connection:
        connection.register_filesystem(StoredObjectFileSystem.build_for_handover(handover))
        found = connection.execute(
            f"SELECT value FROM read_parquet('{SERIES_URL}') ORDER BY timestep_index"
        ).fetchall()
    return [float(row[0]) for row in found]


def _series_of(network: NetworkModel, attribute: str) -> tuple[float, ...] | None:
    held = network.find_component(
        ComponentModel(name="gas", component_type="generator").component_key
    )
    assert held is not None
    return {
        parameter.attribute: tuple(parameter.values.tolist()) for parameter in held.parameters
    }.get(attribute)


def _from_a_handover(
    stored: GitJsonNetworkWarehouse,
    handover: NetworkHandover,
    parent: VersionId,
    attempt: str = ATTEMPT,
) -> VersionInfo:
    return stored.update(
        KEY,
        SolveResult(RunAttempt(run_id=RUN, attempt_id=attempt), handover),
        "results",
        parent_version_id=parent,
    )


class TestWritingTheInputHandover:
    def test_the_topology_keeps_the_structure_and_loses_the_series(
        self, stored: GitJsonNetworkWarehouse, framework: Framework
    ) -> None:
        handover = _handover(InMemoryObjectStore())

        stored.write_handover(KEY, handover, VersionId.LATEST)

        document = read_topology(handover)
        assert [component["name"] for component in document["components"]] == ["gas"]
        assert "values" not in document["parameters"][0]

    @pytest.mark.parametrize(
        "values",
        [LONG, (0.1, 0.2)],
        ids=["the version keeps it as parquet", "the version keeps it inline"],
    )
    def test_every_input_number_reaches_the_handover(
        self,
        stored: GitJsonNetworkWarehouse,
        framework: Framework,
        values: tuple[float, ...],
    ) -> None:
        stored.update(KEY, _input_network(values), "the input the solve reads")
        handover = _handover(InMemoryObjectStore())

        stored.write_handover(KEY, handover, VersionId.LATEST)

        assert _handover_values(handover) == list(values)

    def test_it_writes_the_version_it_was_given_and_not_the_current_one(
        self, stored: GitJsonNetworkWarehouse, framework: Framework
    ) -> None:
        """Only this adapter keeps an older version at all, so only here can the two
        differ."""
        older = stored.update(KEY, _input_network(LONG), "the input the solve reads")
        stored.update(KEY, _input_network((9.0, 9.0)), "an edit made while the solve ran")
        handover = _handover(InMemoryObjectStore())

        stored.write_handover(KEY, handover, older.version_id)

        assert _handover_values(handover) == list(LONG)

    def test_no_partition_becomes_a_python_object(
        self,
        stored: GitJsonNetworkWarehouse,
        framework: Framework,
        monkeypatch: pytest.MonkeyPatch,
    ) -> None:
        """`read_blob_at_path` answers bytes, so a partition read through it is a
        partition held in this process. Git writes each blob straight to a file
        instead."""
        stored.update(KEY, _input_network(LONG), "the input the solve reads")
        real_read = _git.read_blob_at_path

        def _refuse_a_partition(
            root: Path, commit_sha: str, entry_name: str, **named: Any
        ) -> bytes:
            if entry_name.startswith(f"{_git.SERIES_DIRECTORY}/"):
                raise AssertionError(f"{entry_name} was read into memory")
            return real_read(root, commit_sha, entry_name, **named)

        monkeypatch.setattr(_git, "read_blob_at_path", _refuse_a_partition)
        handover = _handover(InMemoryObjectStore())

        stored.write_handover(KEY, handover, VersionId.LATEST)

        assert _handover_values(handover) == list(LONG)

    def test_an_unknown_network_is_refused(
        self, networks: GitJsonNetworkWarehouse, framework: Framework
    ) -> None:
        with pytest.raises(NetworkNotFoundError):
            networks.write_handover(KEY, _handover(InMemoryObjectStore()), VersionId.LATEST)

    def test_an_unknown_version_is_refused(
        self, stored: GitJsonNetworkWarehouse, framework: Framework
    ) -> None:
        with pytest.raises(VersionNotFoundError):
            stored.write_handover(KEY, _handover(InMemoryObjectStore()), VersionId("nope"))

    def test_a_write_that_raises_leaves_no_object_behind(
        self,
        stored: GitJsonNetworkWarehouse,
        framework: Framework,
        monkeypatch: pytest.MonkeyPatch,
    ) -> None:
        """A write through the handover commits when its stream closes, so the object
        this leaves behind would otherwise read as a whole one."""
        store = InMemoryObjectStore()
        _fail_once_the_topology_is_written(monkeypatch)

        with pytest.raises(RuntimeError):
            stored.write_handover(KEY, _handover(store), VersionId.LATEST)

        assert not store.exists(ObjectKey("handover/job-1/0/input/topology.json"))
        assert not store.exists(ObjectKey("handover/job-1/0/input/series.parquet"))

    def test_a_write_of_an_earlier_version_that_raises_leaves_no_object_behind(
        self,
        stored: GitJsonNetworkWarehouse,
        framework: Framework,
        monkeypatch: pytest.MonkeyPatch,
    ) -> None:
        """An earlier version is extracted out of git, which is the other of the two
        places this handover is written from."""
        first = stored.get_record(KEY).version.version_id
        stored.update(KEY, _input_network((0.3, 0.4)), "an edit of its own")
        store = InMemoryObjectStore()
        _fail_once_the_topology_is_written(monkeypatch)

        with pytest.raises(RuntimeError):
            stored.write_handover(KEY, _handover(store), first)

        assert not store.exists(ObjectKey("handover/job-1/0/input/topology.json"))
        assert not store.exists(ObjectKey("handover/job-1/0/input/series.parquet"))


def _discard_partition_blobs(root: Path, commit_sha: str, attribute: str) -> None:
    """Deletes the generator partition's loose objects, so any later extraction of that
    partition fails."""
    prefix = f"{_git.SERIES_DIRECTORY}/component_type=generator/attribute={attribute}"
    paths = _git.list_paths_under(root, commit_sha, prefix)
    assert paths
    blobs = _list_blobs(root, commit_sha)
    for path in paths:
        blob = blobs[path]
        shared = [other for other, sha in blobs.items() if sha == blob and other not in paths]
        assert not shared, f"{path} is the same blob as {shared}, so both would go"
        loose = root / ".git" / "objects" / blob[:2] / blob[2:]
        assert loose.is_file()
        os.chmod(loose, stat.S_IWRITE)
        loose.unlink()


def _list_blobs(root: Path, commit_sha: str) -> dict[str, str]:
    listing = _git._run_git(["ls-tree", "-r", "-z", commit_sha], cwd=root).decode()
    blobs = {}
    for entry in listing.split("\0"):
        if entry:
            header, path = entry.split("\t", 1)
            blobs[path] = header.split()[2]
    return blobs


def _read_staged_lengths(target: StoredObject, root: Path) -> dict[SeriesIdentity, int]:
    return ParquetSeriesReader(target, DuckdbLimits.build_default(root)).read_lengths()


class TestReadingTheInputSeries:
    """A partition holds one attribute of every component of a type, so it can be far
    larger than what a read keeps."""

    def test_a_read_needs_no_partition_its_selection_leaves_out(
        self, stored: GitJsonNetworkWarehouse, framework: Framework, tmp_path: Path
    ) -> None:
        # Arrange
        minimums = tuple(value / 2 for value in LONG)
        info = stored.update(KEY, _input_network(LONG, minimums=minimums), "two partitions")
        _discard_partition_blobs(tmp_path, info.version_id, "p_min_pu")
        target = StoredObject(InMemoryObjectStore(), ObjectKey("staged/series.parquet"))

        # Act
        stored.write_input_series(
            KEY, target, selection=SeriesSelection(attributes=frozenset({"p_max_pu"}))
        )

        # Assert
        assert _read_staged_lengths(target, tmp_path) == {
            SeriesIdentity("generator", "gas", "p_max_pu"): len(LONG)
        }

    def test_a_read_needs_no_partition_of_a_solved_output(
        self,
        stored: GitJsonNetworkWarehouse,
        framework: Framework,
        tmp_path: Path,
        build_solved_handover: Callable[..., Any],
    ) -> None:
        # Arrange
        parent = stored.update(KEY, _input_network(LONG), "the input the solve reads")
        dispatch = tuple(value * 3 for value in LONG)
        solved = build_solved_handover({"p": dispatch}, component_type="generator")
        info = _from_a_handover(stored, solved.handover, parent.version_id)
        _discard_partition_blobs(tmp_path, info.version_id, "p")
        target = StoredObject(InMemoryObjectStore(), ObjectKey("staged/series.parquet"))

        # Act
        stored.write_input_series(KEY, target, version_id=info.version_id)

        # Assert
        assert _read_staged_lengths(target, tmp_path) == {
            SeriesIdentity("generator", "gas", "p_max_pu"): len(LONG)
        }


def test_a_read_lists_the_input_series_without_the_walk_over_the_components(
    stored: GitJsonNetworkWarehouse,
    framework: Framework,
    build_solved_handover: Callable[..., Any],
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    # Arrange
    parent = stored.get_record(KEY).version.version_id
    solved = build_solved_handover({"p": (3.0, 6.0)}, component_type="generator")
    _from_a_handover(stored, solved.handover, parent)

    def refuse(document: Any) -> None:
        raise AssertionError("the components were walked")

    monkeypatch.setattr(_selected_series, "document_without_results", refuse)

    # Act
    held = stored.get_document(KEY).series

    # Assert
    assert held == (HeldSeries(SeriesIdentity("generator", "gas", "p_max_pu"), 2),)


DISPATCH = tuple(value * 3 for value in LONG)
"""Unlike every input, so its partition is a blob of its own."""


class TestReadingTheOutputSeries:
    def test_a_read_needs_no_partition_of_an_input(
        self,
        stored: GitJsonNetworkWarehouse,
        framework: Framework,
        tmp_path: Path,
        build_solved_handover: Callable[..., Any],
    ) -> None:
        # Arrange
        parent = stored.update(KEY, _input_network(LONG), "the input the solve reads")
        solved = build_solved_handover({"p": DISPATCH}, component_type="generator")
        info = _from_a_handover(stored, solved.handover, parent.version_id)
        _discard_partition_blobs(tmp_path, info.version_id, "p_max_pu")
        target = StoredObject(InMemoryObjectStore(), ObjectKey("staged/series.parquet"))

        # Act
        stored.write_output_series(KEY, target)

        # Assert
        assert _read_staged_lengths(target, tmp_path) == {
            SeriesIdentity("generator", "gas", "p"): len(LONG)
        }

    def test_a_read_needs_no_partition_its_selection_leaves_out(
        self,
        stored: GitJsonNetworkWarehouse,
        framework: Framework,
        tmp_path: Path,
        build_solved_handover: Callable[..., Any],
    ) -> None:
        # Arrange
        parent = stored.update(KEY, _input_network(LONG), "the input the solve reads")
        solved = build_solved_handover(
            {"p": DISPATCH, "q": tuple(-value for value in LONG)}, component_type="generator"
        )
        info = _from_a_handover(stored, solved.handover, parent.version_id)
        _discard_partition_blobs(tmp_path, info.version_id, "q")
        target = StoredObject(InMemoryObjectStore(), ObjectKey("staged/series.parquet"))

        # Act
        stored.write_output_series(
            KEY, target, selection=SeriesSelection(attributes=frozenset({"p"}))
        )

        # Assert
        assert _read_staged_lengths(target, tmp_path) == {
            SeriesIdentity("generator", "gas", "p"): len(LONG)
        }


_ZLIB_LEVEL_0_HEADER = b"\x78\x01"


def _is_stored_without_compression(zlib_stream: bytes) -> bool:
    """A zlib header naming the fastest level, then a deflate block of type 0, which
    holds its bytes as they are."""
    return zlib_stream[:2] == _ZLIB_LEVEL_0_HEADER and (zlib_stream[2] >> 1) & 0b11 == 0


def _read_packed_zlib_stream(root: Path, blob: str) -> bytes:
    for index in (root / ".git" / "objects" / "pack").glob("*.idx"):
        verified = subprocess.run(
            _git._build_git_command(["verify-pack", "-v", str(index)]),
            cwd=root,
            capture_output=True,
            check=True,
            text=True,
        ).stdout
        entries = [line.split() for line in verified.splitlines() if line.startswith(blob)]
        if entries:
            break
    else:
        raise AssertionError(f"{blob} is in no pack")
    offset = int(entries[0][4])
    pack = index.with_suffix(".pack").read_bytes()
    # The entry's type and size come first, seven bits a byte while the top bit is set.
    while pack[offset] & 0x80:
        offset += 1
    return pack[offset + 1 :]


def _find_document_blob(root: Path, commit_sha: str) -> str:
    listed = subprocess.run(
        _git._build_git_command(["ls-tree", "-r", commit_sha]),
        cwd=root,
        capture_output=True,
        check=True,
        text=True,
    ).stdout.splitlines()
    (document,) = [line for line in listed if line.endswith(".json")]
    return document.split()[2]


def _find_partition_blob(root: Path, commit_sha: str) -> str:
    listed = subprocess.run(
        _git._build_git_command(
            ["ls-tree", "-r", "--object-only", commit_sha, _git.SERIES_DIRECTORY]
        ),
        cwd=root,
        capture_output=True,
        check=True,
        text=True,
    ).stdout.split()
    assert len(listed) == 1
    return listed[0]


@pytest.fixture()
def opened_over_an_existing_repository(tmp_path: Path) -> GitJsonNetworkWarehouse:
    subprocess.run(_git._build_git_command(["init", "--quiet"]), cwd=tmp_path, check=True)
    networks = GitJsonNetworkWarehouse(tmp_path)
    GitJsonProjectWarehouse(tmp_path, networks).create(ProjectModel(name=KEY.project))
    networks.add(_input_network(), "create network")
    return networks


class TestStoringAPartition:
    """A series read extracts a whole partition, and inflating one is most of its cost."""

    def test_a_new_partition_is_a_loose_object_git_does_not_compress(
        self,
        opened_over_an_existing_repository: GitJsonNetworkWarehouse,
        framework: Framework,
        tmp_path: Path,
    ) -> None:
        # Arrange
        stored = opened_over_an_existing_repository

        # Act
        info = stored.update(KEY, _input_network(LONG), "a partition")

        # Assert
        blob = _find_partition_blob(tmp_path, info.version_id)
        loose = tmp_path / ".git" / "objects" / blob[:2] / blob[2:]
        assert _is_stored_without_compression(loose.read_bytes())

    def test_a_partition_over_the_big_file_threshold_is_packed_uncompressed(
        self,
        opened_over_an_existing_repository: GitJsonNetworkWarehouse,
        framework: Framework,
        tmp_path: Path,
    ) -> None:
        # Arrange
        subprocess.run(
            _git._build_git_command(["config", "core.bigFileThreshold", "1"]),
            cwd=tmp_path,
            check=True,
        )

        # Act
        info = opened_over_an_existing_repository.update(KEY, _input_network(LONG), "a partition")

        # Assert
        blob = _find_partition_blob(tmp_path, info.version_id)
        assert _is_stored_without_compression(_read_packed_zlib_stream(tmp_path, blob))

    def test_the_document_is_a_loose_object_git_compresses(
        self,
        opened_over_an_existing_repository: GitJsonNetworkWarehouse,
        framework: Framework,
        tmp_path: Path,
    ) -> None:
        # Arrange
        stored = opened_over_an_existing_repository

        # Act
        info = stored.update(KEY, _input_network(LONG), "a document")

        # Assert
        blob = _find_document_blob(tmp_path, info.version_id)
        loose = tmp_path / ".git" / "objects" / blob[:2] / blob[2:]
        assert not _is_stored_without_compression(loose.read_bytes())


class TestAParentThatKeepsItsNumbersInParquet:
    """A stored document holds none of a long series' numbers, and git writes a fresh
    tree for each version. So a version authored from such a parent copies the parent's
    blobs into its own commit, or it names numbers no commit holds."""

    @pytest.fixture()
    def parent(self, stored: GitJsonNetworkWarehouse) -> VersionInfo:
        return stored.update(KEY, _input_network(LONG), "the input the solve reads")

    def test_the_authored_version_keeps_the_parent_input_series(
        self,
        stored: GitJsonNetworkWarehouse,
        framework: Framework,
        parent: VersionInfo,
        build_solved_handover: Callable[..., Any],
    ) -> None:
        solved = build_solved_handover({"p": (1.0, 2.0)}, component_type="generator")

        info = _from_a_handover(stored, solved.handover, parent.version_id)

        read = stored.get_version(KEY, version_id=info.version_id).network
        assert _series_of(read, "p_max_pu") == LONG

    def test_the_authored_version_holds_the_solved_series(
        self,
        stored: GitJsonNetworkWarehouse,
        framework: Framework,
        parent: VersionInfo,
        build_solved_handover: Callable[..., Any],
    ) -> None:
        solved = build_solved_handover({"p": (1.0, 2.0)}, component_type="generator")

        info = _from_a_handover(stored, solved.handover, parent.version_id)

        read = stored.get_version(KEY, version_id=info.version_id).network
        assert _series_of(read, "p") == (1.0, 2.0)

    def test_it_is_authored_from_the_version_the_run_read(
        self,
        stored: GitJsonNetworkWarehouse,
        framework: Framework,
        parent: VersionInfo,
        build_solved_handover: Callable[..., Any],
    ) -> None:
        """The property #208 gives this adapter alone: a person's edit during the solve
        does not reach the version the run authored."""
        stored.update(KEY, _input_network((9.0, 9.0)), "an edit made while the solve ran")
        solved = build_solved_handover({"p": (1.0, 2.0)}, component_type="generator")

        info = _from_a_handover(stored, solved.handover, parent.version_id)

        read = stored.get_version(KEY, version_id=info.version_id).network
        assert _series_of(read, "p_max_pu") == LONG


class TestARunVersionNobodyOvertook:
    """A run's version takes the current version when the current version is still the
    one the run read. It therefore publishes the mirror that `NON_VERSIONED` reads."""

    @pytest.fixture()
    def published(
        self, stored: GitJsonNetworkWarehouse, build_solved_handover: Callable[..., Any]
    ) -> VersionInfo:
        solved = build_solved_handover({"p": (1.0, 2.0)}, component_type="generator")
        return _from_a_handover(stored, solved.handover, stored.get_version(KEY).version.version_id)

    def test_it_becomes_the_current_version(
        self, stored: GitJsonNetworkWarehouse, framework: Framework, published: VersionInfo
    ) -> None:
        assert stored.get_record(KEY).version.version_id == published.version_id

    def test_it_still_names_the_run_that_wrote_it(
        self, stored: GitJsonNetworkWarehouse, framework: Framework, published: VersionInfo
    ) -> None:
        assert published.authoring_run_id == RUN

    def test_it_publishes_the_mirror(
        self,
        stored: GitJsonNetworkWarehouse,
        framework: Framework,
        published: VersionInfo,
        tmp_path: Path,
    ) -> None:
        """No `NetworkModel` is built on this path, so the mirror is written from the
        document."""
        mirrored = JsonNetworkWarehouse(tmp_path).get_version(KEY).network

        assert build_network_record_path(tmp_path, KEY.project, KEY.name).exists()
        assert _series_of(mirrored, "p") == (1.0, 2.0)


def test_a_replay_that_read_no_version_before_the_lock_returns_the_one_it_finds(
    stored: GitJsonNetworkWarehouse,
    framework: Framework,
    build_solved_handover: Callable[..., Any],
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    # The attempt lookup runs before the per-network lock, so two replays of one attempt
    # both read no version and both try to create the attempt ref unborn.
    parent = stored.update(KEY, _input_network(LONG), "the input the solve reads")
    solved = build_solved_handover({"p": (1.0, 2.0)}, component_type="generator")
    first = _from_a_handover(stored, solved.handover, parent.version_id)
    lookups = {"seen": 0}
    real = GitJsonNetworkWarehouse._find_version_this_attempt_wrote

    def _stale_once(self: GitJsonNetworkWarehouse, attempt_id: str) -> VersionInfo | None:
        lookups["seen"] += 1
        return None if lookups["seen"] == 1 else real(self, attempt_id)

    monkeypatch.setattr(GitJsonNetworkWarehouse, "_find_version_this_attempt_wrote", _stale_once)

    again = _from_a_handover(stored, solved.handover, parent.version_id)

    assert again.version_id == first.version_id


def test_an_authored_write_refuses_a_parent_deleted_while_it_ran(
    stored: GitJsonNetworkWarehouse,
    framework: Framework,
    build_solved_handover: Callable[..., Any],
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """A version's parent sha is read before the record lock is taken, so a version that
    is neither current nor a parent is deletable right up to the moment the next authored
    write creates its child ref. The no-op ref update on the parent is what catches it."""
    person = stored.update(KEY, _input_network(LONG), "the input the solve reads")
    first = _from_a_handover(
        stored,
        build_solved_handover({"p": (1.0, 2.0)}, component_type="generator").handover,
        person.version_id,
        attempt="attempt-one",
    )
    # The run took the current version, and the current one cannot be deleted. The edit
    # branches off the input, so the run's version keeps no derived version either.
    stored.update(
        KEY, _input_network(LONG), "an edit after the solve", parent_version_id=person.version_id
    )
    solved = build_solved_handover({"p": (3.0, 4.0)}, component_type="generator")
    real = GitJsonNetworkWarehouse._point_refs_at

    def _delete_the_parent_first(
        self: GitJsonNetworkWarehouse, key: NetworkKey, commit_sha: str, save: Any
    ) -> None:
        monkeypatch.undo()
        stored.delete_version(KEY, first.version_id)
        real(self, key, commit_sha, save)

    monkeypatch.setattr(GitJsonNetworkWarehouse, "_point_refs_at", _delete_the_parent_first)

    with pytest.raises(GitCommandError):
        _from_a_handover(stored, solved.handover, first.version_id, attempt="attempt-two")
