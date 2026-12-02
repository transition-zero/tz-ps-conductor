"""A series save on git writes the files holding a changed series, and carries the rest.

Each test reads the commit's tree, so it sees exactly which blobs the save wrote again.
"""

from __future__ import annotations

from pathlib import Path
from typing import Any

import numpy as np
import pytest
from tz_ps_datawarehouse import ComponentsChange, NetworkWarehouse, PutComponent, SeriesChange
from tz_ps_datawarehouse.adapters.outbound.git_document_store import _git
from tz_ps_datawarehouse.adapters.outbound.git_document_store._paths import (
    encode_project_segment,
    encode_segment,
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
from tz_ps_models import (
    ComponentModel,
    ComponentType,
    Framework,
    NetworkKey,
    NetworkModel,
    ObjectKey,
    Parameter,
    ParameterType,
    ProjectModel,
    SeriesIdentity,
    SeriesSupport,
    ValueType,
    VersionId,
)
from tz_ps_models.expressions import AttributeKind
from tz_ps_ports import StoredObject
from tz_ps_testing.in_memory_object_store import InMemoryObjectStore
from tz_ps_testing.series_parquet import write_series_parquet

FRAMEWORK = "carry_fw"

KEY = NetworkKey(project="acme", name="baseline")

TIMESTEP_COUNT = 600
"""Longer than the inline limit, so every series goes to parquet."""

GENERATOR_COUNT = 8

LOAD_COUNT = 3

_TYPES = {"Generator": "p_max_pu", "Load": "p_set"}


def _parameter_type(name: str) -> ParameterType:
    return ParameterType(
        name=name,
        framework_name=FRAMEWORK,
        value_type=ValueType.FLOAT,
        series_support=SeriesSupport.OPTIONAL,
        display_name=name,
        is_output_field=False,
        kind=AttributeKind.INPUT,
    )


class _CarryFramework(Framework):
    @property
    def name(self) -> str:
        return FRAMEWORK

    @property
    def component_types(self) -> tuple[ComponentType, ...]:
        return tuple(
            ComponentType(
                name=component_type,
                framework_name=FRAMEWORK,
                url_token=component_type.lower() + "s",
                parameter_types=(_parameter_type(attribute),),
            )
            for component_type, attribute in _TYPES.items()
        )

    def build_component(self, data: dict[str, Any]) -> ComponentModel:
        return ComponentModel(**data)

    def import_network(self, network: Any, *, name: str | None = None) -> NetworkModel:
        raise NotImplementedError


@pytest.fixture(autouse=True)
def framework(monkeypatch: pytest.MonkeyPatch) -> Framework:
    monkeypatch.setattr("tz_ps_models.framework._frameworks", {})
    return Framework.register(_CarryFramework())


def _build_values(seed: int) -> np.ndarray:
    return np.random.default_rng(seed).random(TIMESTEP_COUNT)


def _build_network() -> NetworkModel:
    network = NetworkModel(
        project_name=KEY.project,
        name=KEY.name,
        framework_name=FRAMEWORK,
        timesteps=tuple(f"t{index}" for index in range(TIMESTEP_COUNT)),
    )
    counts = {"Generator": GENERATOR_COUNT, "Load": LOAD_COUNT}
    seed = 0
    for component_type, attribute in _TYPES.items():
        for number in range(counts[component_type]):
            component = ComponentModel(
                name=f"{component_type}-{number}", component_type=component_type
            )
            network.add_or_replace(component)
            seed += 1
            component.set_parameter(
                Parameter(attribute=attribute, values=_build_values(seed)),
                capable=frozenset({attribute}),
            )
    return network


@pytest.fixture()
def networks(tmp_path: Path) -> GitJsonNetworkWarehouse:
    warehouse = GitJsonNetworkWarehouse(tmp_path)
    GitJsonProjectWarehouse(tmp_path, warehouse).create(ProjectModel(name=KEY.project))
    warehouse.add(_build_network(), "import")
    return warehouse


@pytest.fixture()
def several_parts_for_each_group(monkeypatch: pytest.MonkeyPatch) -> None:
    """The import writes a long group as several files; the real threshold is far above a
    test network."""
    monkeypatch.setattr("tz_ps_datawarehouse.adapters.outbound._series_view.PART_VALUE_COUNT", 200)


@pytest.fixture()
def one_file_for_each_generator(monkeypatch: pytest.MonkeyPatch) -> None:
    """A test network is far below the real target size, so the target comes down to it."""
    monkeypatch.setattr(
        "tz_ps_datawarehouse.adapters.outbound._series_files.TARGET_FILE_BYTES",
        TIMESTEP_COUNT * 8,
    )


def _build_change(series: dict[SeriesIdentity, Any]) -> SeriesChange:
    parquet = StoredObject(InMemoryObjectStore(), ObjectKey("upload/a-request/series.parquet"))
    write_series_parquet(parquet, series)
    return SeriesChange(parquet)


def _read_values(networks: NetworkWarehouse, identity: SeriesIdentity) -> tuple[float, ...]:
    network = networks.get_version(KEY).network
    component = network.find_component(
        ComponentModel(
            name=identity.component_name, component_type=identity.component_type
        ).component_key
    )
    assert component is not None
    found = {parameter.attribute: parameter.values for parameter in component.parameters}
    return tuple(found[identity.attribute].tolist())


def _list_blobs(root: Path, version: VersionId) -> dict[str, str]:
    return {
        path: blob_sha
        for path, blob_sha in _git.list_blobs_under(root, str(version), _git.SERIES_DIRECTORY)
    }


def _change_one_generator(
    networks: GitJsonNetworkWarehouse, number: int = 0
) -> tuple[SeriesIdentity, np.ndarray, VersionId]:
    identity = SeriesIdentity("Generator", f"Generator-{number}", "p_max_pu")
    values = np.array(_read_values(networks, identity))
    values[:3] = (0.11, 0.22, 0.33)
    written = networks.write_series(KEY, _build_change({identity: values}), "change three hours")
    return identity, values, written.version.version_id


class TestAPartitionHoldingNoChangedSeries:
    def test_every_file_of_it_keeps_its_blob(self, tmp_path: Path, networks: Any) -> None:
        before = _list_blobs(tmp_path, networks.get_version(KEY).version.version_id)

        _, _, version = _change_one_generator(networks)

        after = _list_blobs(tmp_path, version)
        loads = [path for path in before if "component_type=Load" in path]
        assert loads
        assert all(after[path] == before[path] for path in loads)

    def test_the_partition_holding_the_change_is_written_again(
        self, tmp_path: Path, networks: Any
    ) -> None:
        before = _list_blobs(tmp_path, networks.get_version(KEY).version.version_id)

        _, _, version = _change_one_generator(networks)

        after = _list_blobs(tmp_path, version)
        generators = [path for path in before if "component_type=Generator" in path]
        assert any(after[path] != before[path] for path in generators)

    def test_every_series_reads_back_as_it_was_written(self, networks: Any) -> None:
        identity, values, _ = _change_one_generator(networks)

        assert _read_values(networks, identity) == pytest.approx(tuple(values.tolist()))

    def test_an_untouched_series_keeps_the_numbers_the_import_wrote(self, networks: Any) -> None:
        untouched = SeriesIdentity("Load", "Load-1", "p_set")
        before = _read_values(networks, untouched)

        _change_one_generator(networks)

        assert _read_values(networks, untouched) == before

    def test_the_parent_version_still_reads_its_own_numbers(self, networks: Any) -> None:
        identity = SeriesIdentity("Generator", "Generator-0", "p_max_pu")
        parent = networks.get_version(KEY).version.version_id
        before = _read_values(networks, identity)

        _change_one_generator(networks)

        held = networks.get_version(KEY, version_id=parent).network.find_component(
            ComponentModel(name="Generator-0", component_type="Generator").component_key
        )
        assert tuple(held.parameters[0].values.tolist()) == before


@pytest.mark.usefixtures("one_file_for_each_generator")
class TestAPartitionSplitIntoFiles:
    def test_the_partition_is_written_as_several_files(self, tmp_path: Path, networks: Any) -> None:
        held = _list_blobs(tmp_path, networks.get_version(KEY).version.version_id)

        generators = [path for path in held if "component_type=Generator" in path]
        assert len(generators) > 1

    def test_most_of_the_partition_keeps_its_blobs(self, tmp_path: Path, networks: Any) -> None:
        before = _list_blobs(tmp_path, networks.get_version(KEY).version.version_id)

        _, _, version = _change_one_generator(networks)

        after = _list_blobs(tmp_path, version)
        assert len(_list_rewritten_groups(before, after, "component_type=Generator")) == 1

    def test_every_series_of_the_partition_still_reads_back(self, networks: Any) -> None:
        before = {
            SeriesIdentity("Generator", f"Generator-{number}", "p_max_pu"): _read_values(
                networks, SeriesIdentity("Generator", f"Generator-{number}", "p_max_pu")
            )
            for number in range(GENERATOR_COUNT)
        }

        identity, values, _ = _change_one_generator(networks)

        for held, numbers in before.items():
            expected = tuple(values.tolist()) if held == identity else numbers
            assert _read_values(networks, held) == pytest.approx(expected)

    def test_a_second_save_of_another_component_carries_the_first_one_s_file(
        self, tmp_path: Path, networks: Any
    ) -> None:
        """The hash keeps a component in its file, so one save does not move another."""
        _change_one_generator(networks, number=0)
        before = _list_blobs(tmp_path, networks.get_version(KEY).version.version_id)

        _, _, version = _change_one_generator(networks, number=5)

        after = _list_blobs(tmp_path, version)
        assert len(_list_rewritten_groups(before, after, "component_type=Generator")) == 1
        assert not _list_rewritten_groups(before, after, "component_type=Load")


@pytest.mark.usefixtures("one_file_for_each_generator")
class TestASaveThatRemovesASeriesFromASplitPartition:
    """A removal changes the partition's series count, so the save writes every file of it
    again. A carried file would hold the rows of the split the parent had."""

    @staticmethod
    def _remove_one_generator(networks: GitJsonNetworkWarehouse) -> VersionId:
        removed = SeriesIdentity("Generator", "Generator-0", "p_max_pu")
        change = SeriesChange(_build_change({}).series_to_write, frozenset({removed}))
        return networks.write_series(KEY, change, "remove one series").version.version_id

    def test_no_file_of_the_partition_keeps_its_blob(self, tmp_path: Path, networks: Any) -> None:
        before = _list_blobs(tmp_path, networks.get_version(KEY).version.version_id)

        after = _list_blobs(tmp_path, self._remove_one_generator(networks))

        generators = [path for path in before if "component_type=Generator" in path]
        assert generators
        assert not [path for path in generators if after.get(path) == before[path]]

    def test_every_series_the_partition_keeps_still_reads_back(self, networks: Any) -> None:
        kept = {
            SeriesIdentity("Generator", f"Generator-{number}", "p_max_pu"): _read_values(
                networks, SeriesIdentity("Generator", f"Generator-{number}", "p_max_pu")
            )
            for number in range(1, GENERATOR_COUNT)
        }

        self._remove_one_generator(networks)

        for identity, numbers in kept.items():
            assert _read_values(networks, identity) == pytest.approx(numbers)


@pytest.mark.usefixtures("one_file_for_each_generator")
class TestTheMirrorAfterACarryingSave:
    def test_it_holds_every_file_the_commit_names(self, tmp_path: Path, networks: Any) -> None:
        _, _, version = _change_one_generator(networks)

        committed = set(_list_blobs(tmp_path, version))
        mirrored = {
            f"{_git.SERIES_DIRECTORY}/{path.relative_to(directory).as_posix()}"
            for directory in _list_mirror_directories(tmp_path)
            for path in directory.rglob("*.parquet")
        }
        assert mirrored == committed

    def test_it_answers_the_series_the_save_wrote(self, tmp_path: Path, networks: Any) -> None:
        identity, values, _ = _change_one_generator(networks)

        mirrored = JsonNetworkWarehouse(tmp_path)

        assert mirrored.get_series_index(KEY).series
        assert _read_values(mirrored, identity) == pytest.approx(tuple(values.tolist()))


@pytest.mark.usefixtures("one_file_for_each_generator")
class TestAMirrorRecordSplitAnotherWay:
    """The mirror is where NON_VERSIONED reads, and a save carries files into it by name.
    A record whose files are not the parent commit's holds other rows under those names,
    so the save must write the whole version there instead.
    """

    @staticmethod
    def _split_every_generator_file(root: Path) -> None:
        """Each generator file of the record, as two files of half the rows. This is what
        a second write of the same rows can leave behind, because DuckDB chooses for
        itself how many files a group takes."""
        import duckdb

        connection = duckdb.connect()
        for directory in _list_mirror_directories(root):
            files = sorted(directory.rglob("component_type=Generator/**/group_*.parquet"))
            held = []
            for number, file in enumerate(files):
                source = file.with_name(f"source-{number}.tmp")
                file.rename(source)
                held.append((file, source))
            for number, (file, source) in enumerate(held):
                counted = connection.execute(
                    f"SELECT count(*) FROM read_parquet('{source}')"
                ).fetchone()
                assert counted is not None
                rows = int(counted[0])
                for half, (offset, limit) in enumerate([(0, rows // 2), (rows // 2, rows)]):
                    name = _build_part_name(file.name, number * 2 + half)
                    connection.execute(
                        f"COPY (SELECT * FROM read_parquet('{source}') "
                        f"LIMIT {limit - offset} OFFSET {offset}) "
                        f"TO '{file.with_name(name)}' (FORMAT PARQUET)"
                    )
                source.unlink()

    def test_the_whole_version_reaches_the_record(self, tmp_path: Path, networks: Any) -> None:
        before = {
            SeriesIdentity("Generator", f"Generator-{number}", "p_max_pu"): _read_values(
                networks, SeriesIdentity("Generator", f"Generator-{number}", "p_max_pu")
            )
            for number in range(1, GENERATOR_COUNT)
        }
        self._split_every_generator_file(tmp_path)

        _change_one_generator(networks)

        read_where_non_versioned_reads = JsonNetworkWarehouse(tmp_path).get_version(KEY).network
        for identity, numbers in before.items():
            component = read_where_non_versioned_reads.find_component(
                ComponentModel(
                    name=identity.component_name, component_type=identity.component_type
                ).component_key
            )
            assert component is not None
            assert tuple(component.parameters[0].values.tolist()) == pytest.approx(numbers)


@pytest.mark.usefixtures("one_file_for_each_generator", "several_parts_for_each_group")
class TestTheMirrorAfterAWholeRepublish:
    """A republish copies the commit's files. Writing the rows again would split a group
    into a different number of files, and no later save could carry any of them."""

    def test_it_holds_every_file_the_commit_names(self, tmp_path: Path, networks: Any) -> None:
        stale = networks.get_version(KEY).version.version_id
        _, _, version = _change_one_generator(networks)
        committed = set(_list_blobs(tmp_path, version))
        assert [name for name in committed if name.endswith("_1.parquet")]
        _mark_the_mirror_as_published_at(tmp_path, stale)

        GitJsonNetworkWarehouse(tmp_path)

        mirrored = {
            f"{_git.SERIES_DIRECTORY}/{path.relative_to(directory).as_posix()}"
            for directory in _list_mirror_directories(tmp_path)
            for path in directory.rglob("*.parquet")
        }
        assert mirrored == committed


def _mark_the_mirror_as_published_at(root: Path, version: VersionId) -> None:
    """The marker a publish of ``version`` would leave, so the next warehouse finds the
    record one version behind and publishes the current version whole."""
    record = next(root.rglob("network.json"))
    _git.record_mirror_publish(root, _build_mirror_ref(), record.stat().st_mtime_ns, str(version))


def _build_mirror_ref() -> str:
    return _git.build_network_mirror_ref(
        encode_project_segment(KEY.project), encode_segment(KEY.name)
    )


def _build_part_name(name: str, part: int) -> str:
    return f"{name.rsplit('_', 1)[0]}_{part}.parquet"


def _list_rewritten_groups(before: dict[str, str], after: dict[str, str], holds: str) -> set[str]:
    """Each rewritten file of a partition by its group, so a group written as several
    files counts once."""
    return {
        _build_part_name(Path(path).name, 0)
        for path in before
        if holds in path and after.get(path) != before[path]
    }


def _list_mirror_directories(root: Path) -> list[Path]:
    return [path for path in root.rglob("series-*") if path.is_dir()]


class TestASaveThatAlsoChangesComponents:
    """A rename moves a series between files without changing the series itself, so such
    a save carries nothing and reads every file of the parent."""

    def test_it_carries_no_file(self, networks: Any, monkeypatch: pytest.MonkeyPatch) -> None:
        plans = _record_the_carry_plans(monkeypatch)
        identity = SeriesIdentity("Generator", "Generator-0", "p_max_pu")
        values = np.array(_read_values(networks, identity))
        values[:3] = (0.11, 0.22, 0.33)

        networks.write_series(
            KEY,
            _build_change({identity: values}),
            "change a series and a component",
            components_change=_add_a_generator(),
        )

        assert [plan.has_no_carried_file for plan in plans] == [True]

    def test_every_series_still_reads_back(self, networks: Any) -> None:
        identity = SeriesIdentity("Generator", "Generator-0", "p_max_pu")
        values = np.array(_read_values(networks, identity))
        values[:3] = (0.11, 0.22, 0.33)
        untouched = _read_values(networks, SeriesIdentity("Load", "Load-1", "p_set"))

        networks.write_series(
            KEY,
            _build_change({identity: values}),
            "change a series and a component",
            components_change=_add_a_generator(),
        )

        assert _read_values(networks, identity) == pytest.approx(tuple(values.tolist()))
        assert _read_values(networks, SeriesIdentity("Load", "Load-1", "p_set")) == untouched


def _add_a_generator() -> ComponentsChange:
    """A put of a component holding no series, which still names a components change."""
    return ComponentsChange(
        put_components=(
            PutComponent(ComponentModel(name="Generator-new", component_type="Generator")),
        )
    )


def _record_the_carry_plans(monkeypatch: pytest.MonkeyPatch) -> list[Any]:
    plans: list[Any] = []
    build = GitJsonNetworkWarehouse._build_carry_plan

    def record(self: Any, *arguments: Any) -> Any:
        plan = build(self, *arguments)
        plans.append(plan)
        return plan

    monkeypatch.setattr(GitJsonNetworkWarehouse, "_build_carry_plan", record)
    return plans
