"""Interop between the two backends, in both directions, so switching
``warehouse_kind`` needs no separate step either way.

Records written for NON_VERSIONED are imported into git by a scan that reruns on
every construction rather than once (``TestTheImportLeavesItsSource`` - see
``test_git_migration.py``); every git write that moves "current" mirrors itself into
the same JSON/parquet layout NON_VERSIONED reads
(``TestTheGitWarehouseWritesWhatJsonReads``); and a mirror record that has gone
missing is reconciled the same way an edited one is
(``TestAMirrorRecordThatWentMissing``).
"""

from __future__ import annotations

import json
import logging
from collections.abc import Callable
from datetime import UTC, datetime
from pathlib import Path
from shutil import rmtree
from typing import Any, NamedTuple

import pytest
from tz_ps_datawarehouse import CorruptRecordError, SolveResult, StepSave
from tz_ps_datawarehouse.adapters.outbound._series_codec import StoredSeries
from tz_ps_datawarehouse.adapters.outbound.git_document_store import (
    _git,
    json_network_warehouse,
    json_project_warehouse,
)
from tz_ps_datawarehouse.adapters.outbound.git_document_store._paths import (
    build_network_record_path,
    build_project_record_path,
    encode_project_segment,
    encode_segment,
    list_series_directories,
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
from tz_ps_datawarehouse.adapters.outbound.git_document_store.json_project_warehouse import (
    JsonProjectWarehouse,
)
from tz_ps_datawarehouse.adapters.outbound.git_document_store.stored_network import StoredNetwork
from tz_ps_datawarehouse.config import DEFAULT_MAX_INLINE_SERIES_LENGTH
from tz_ps_datawarehouse.errors import GitCommandError
from tz_ps_models import (
    AuthoringStep,
    ComponentKey,
    ComponentModel,
    FloatArray,
    NetworkKey,
    NetworkModel,
    NetworkStatus,
    Parameter,
    ProjectModel,
    RunAttempt,
    RunValueKind,
    RunValueName,
    SeriesIdentity,
)
from tz_ps_ports import NetworkHandover

KEY = NetworkKey(project="acme", name="baseline")


class Pair(NamedTuple):
    projects: JsonProjectWarehouse | GitJsonProjectWarehouse
    networks: JsonNetworkWarehouse | GitJsonNetworkWarehouse


@pytest.fixture(autouse=True)
def clear_registry(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr("tz_ps_models.framework._frameworks", {})


def _json_pair(root: Path) -> Pair:
    networks = JsonNetworkWarehouse(root)
    return Pair(JsonProjectWarehouse(root, networks), networks)


def _git_pair(root: Path) -> Pair:
    networks = GitJsonNetworkWarehouse(root)
    return Pair(GitJsonProjectWarehouse(root, networks), networks)


def _network(*, components: tuple[ComponentModel, ...] = ()) -> NetworkModel:
    network = NetworkModel(project_name=KEY.project, name=KEY.name, framework_name="pypsa")
    network.set_components(list(components))
    return network


def _bus(name: str) -> ComponentModel:
    return ComponentModel(name=name, component_type="Bus")


_SOLVED = ComponentKey(name="gas", component_type="Generator")


def _solvable(
    *,
    components: tuple[ComponentModel, ...] = (),
    status: NetworkStatus = NetworkStatus.NOT_RUN,
) -> NetworkModel:
    """A network with the timesteps and the component a handover's series belong to."""
    generator = ComponentModel(name=_SOLVED.name, component_type=_SOLVED.component_type)
    network = _network(components=(generator, *components))
    network.timesteps = ("t0", "t1", "t2")
    network.status = status
    return network


def _solved_handover(build_solved_handover: Callable[..., Any]) -> NetworkHandover:
    """The output handover a solve of ``_solvable()`` writes, without running one."""
    solved = build_solved_handover(
        {"p": (1.5, 2.5, 3.5)},
        component=_SOLVED.name,
        component_type=_SOLVED.component_type,
        timesteps=("t0", "t1", "t2"),
    )
    handover: NetworkHandover = solved.handover
    return handover


def _solved_values(network: NetworkModel) -> tuple[float, ...] | None:
    """What the solve wrote for the one component it wrote for, if anything."""
    held = network.find_component(_SOLVED)
    assert held is not None
    return {
        parameter.attribute: tuple(parameter.values.tolist()) for parameter in held.parameters
    }.get("p")


class TestTheImportLeavesItsSource:
    def test_the_network_it_imported_is_still_readable_on_json(self, tmp_path: Path) -> None:
        original = _json_pair(tmp_path)
        original.projects.create(ProjectModel(name="acme"))
        original.networks.add(_network(components=(_bus("b1"),)), "v1")

        _git_pair(tmp_path)

        stored = _json_pair(tmp_path).networks.get_version(KEY).network
        assert [component.name for component in stored.components] == ["b1"]

    def test_the_network_it_imported_names_the_import_that_created_it(self, tmp_path: Path) -> None:
        # Arrange
        original = _json_pair(tmp_path)
        original.projects.create(ProjectModel(name="acme"))
        original.networks.add(_network(), "Import iberia.nc", authoring_import_id="import-1")

        # Act
        git = _git_pair(tmp_path)

        # Assert
        assert git.networks.list_versions(KEY)[0].authoring_import_id == "import-1"

    def test_the_network_it_imported_names_the_workflow_step_that_created_it(
        self, tmp_path: Path
    ) -> None:
        # Arrange
        step = AuthoringStep(workflow_run_id="workflow-run-1", step_key="save")
        original = _json_pair(tmp_path)
        original.projects.create(ProjectModel(name="acme"))
        original.networks.add(_network(), "workflow save", authoring_step=step)

        # Act
        git = _git_pair(tmp_path)

        # Assert
        assert git.networks.list_versions(KEY)[0].authoring_step == step

    def test_a_malformed_workflow_step_is_a_corrupt_record(self, tmp_path: Path) -> None:
        # Arrange
        original = _json_pair(tmp_path)
        original.projects.create(ProjectModel(name="acme"))
        original.networks.add(_network(), "v1")
        record = build_network_record_path(tmp_path, KEY.project, KEY.name)
        stored = json.loads(record.read_text(encoding="utf-8"))
        record.write_text(json.dumps({**stored, "authoring_step": "not a step"}), encoding="utf-8")

        # Act and assert
        with pytest.raises(CorruptRecordError, match="baseline"):
            _git_pair(tmp_path)

    @pytest.mark.parametrize(
        ("earlier", "earlier_import_id"),
        [(_network(), "import-1"), (_network(components=(_bus("b1"),)), None)],
        ids=["same-content", "other-content"],
    )
    def test_a_network_recreated_on_json_starts_a_new_history(
        self, tmp_path: Path, earlier: NetworkModel, earlier_import_id: str | None
    ) -> None:
        # Arrange
        git = _git_pair(tmp_path)
        git.projects.create(ProjectModel(name="acme"))
        git.networks.add(earlier, "v1", authoring_import_id=earlier_import_id)
        git.networks.update(KEY, earlier, "v2")
        json = _json_pair(tmp_path)
        json.networks.delete(KEY)
        json.networks.add(_network(), "Import iberia.nc", authoring_import_id="import-2")

        # Act
        recreated = _git_pair(tmp_path)

        # Assert
        refs = _git.read_network_refs(tmp_path)[
            encode_project_segment(KEY.project), encode_segment(KEY.name)
        ]
        assert refs.current is not None
        current = _git.read_commit_metadata(tmp_path, refs.current)
        assert current.parent_sha is None
        assert current.authoring_import_id == "import-2"
        assert [sha for _, sha in refs.versions] == [refs.current]
        assert [version.version_id for version in recreated.networks.list_versions(KEY)] == [
            refs.current
        ]

    def test_a_run_s_values_survive_the_import_and_a_mirror_republish(
        self, tmp_path: Path, build_solved_handover: Callable[..., Any]
    ) -> None:
        # Arrange
        json = _json_pair(tmp_path)
        json.projects.create(ProjectModel(name="acme"))
        created = json.networks.add(_solvable(), "v1")
        solved = build_solved_handover(
            run_values=[("measure", "capex", "Generator", "gas", "north", None, 10.0)]
        )
        json.networks.update(
            KEY,
            SolveResult(RunAttempt(run_id="run-1", attempt_id="attempt-1"), solved.handover),
            "run output",
            parent_version_id=created.version_id,
        )
        expected = [RunValueName(RunValueKind.MEASURE, "capex")]

        # Act
        git = _git_pair(tmp_path)

        # Assert
        assert git.networks.list_run_value_names(KEY) == expected
        _strip_the_mirror(tmp_path, KEY)
        republished = _git_pair(tmp_path)
        assert republished.networks.list_run_value_names(KEY) == expected
        assert JsonNetworkWarehouse(tmp_path).list_run_value_names(KEY) == expected

    def test_a_network_recreated_on_json_leaves_no_run_values_added_to_its_old_history(
        self, tmp_path: Path, build_solved_handover: Callable[..., Any]
    ) -> None:
        # Arrange
        git = _git_pair(tmp_path)
        git.projects.create(ProjectModel(name="acme"))
        first = git.networks.add(_network(), "v1", authoring_import_id="import-1")
        added = build_solved_handover(
            run_values=[("measure", "revenue", "Generator", "gas", None, None, 70.0)],
            computed_measures=("revenue",),
            prefix="measures/run-1",
        ).handover.run_values
        git.networks.update_run_values(KEY, added, version_id=first.version_id)
        json = _json_pair(tmp_path)
        json.networks.delete(KEY)
        json.networks.add(_network(), "Import iberia.nc", authoring_import_id="import-2")

        # Act
        _git_pair(tmp_path)

        # Assert
        assert _git.list_refs(tmp_path, _git.RUN_VALUES_REFS_PREFIX) == []

    def test_the_project_it_imported_is_still_readable_on_json(self, tmp_path: Path) -> None:
        _json_pair(tmp_path).projects.create(ProjectModel(name="acme", description="kept"))

        _git_pair(tmp_path)

        assert _json_pair(tmp_path).projects.get("acme").project.description == "kept"


class TestTheGitWarehouseWritesWhatJsonReads:
    """The mirror: a write through the git adapters that moves "current" is
    immediately readable through the JSON adapters, with no conversion step."""

    def test_a_network_created_through_git_is_readable_on_json(self, tmp_path: Path) -> None:
        git = _git_pair(tmp_path)
        git.projects.create(ProjectModel(name="acme"))
        git.networks.add(_network(components=(_bus("b1"),)), "v1")

        stored = JsonNetworkWarehouse(tmp_path).get_version(KEY).network
        assert [component.name for component in stored.components] == ["b1"]

    def test_an_update_moves_what_json_reads(self, tmp_path: Path) -> None:
        git = _git_pair(tmp_path)
        git.projects.create(ProjectModel(name="acme"))
        git.networks.add(_network(), "v1")

        git.networks.update(KEY, _network(components=(_bus("b1"),)), "v2")

        stored = JsonNetworkWarehouse(tmp_path).get_version(KEY).network
        assert [component.name for component in stored.components] == ["b1"]

    def test_a_run_that_did_not_succeed_still_moves_the_json_record(self, tmp_path: Path) -> None:
        """A failed solve takes the current version on the same terms as a successful
        one, so the mirror follows it there. What it publishes reports the failure and
        holds no results."""
        git = _git_pair(tmp_path)
        git.projects.create(ProjectModel(name="acme"))
        created = git.networks.add(_network(), "v1")
        before = JsonNetworkWarehouse(tmp_path).get_version(KEY).version.version_id

        git.networks.update(
            KEY,
            SolveResult(RunAttempt(run_id="run-1", attempt_id="attempt-1")),
            "run output",
            status=NetworkStatus.FAILED,
            parent_version_id=created.version_id,
        )

        mirrored = JsonNetworkWarehouse(tmp_path).get_version(KEY)
        assert mirrored.network.status is NetworkStatus.FAILED
        assert mirrored.version.version_id != before

    def test_a_successful_run_publishes_its_outputs_where_json_reads_them(
        self, tmp_path: Path, build_solved_handover: Callable[..., Any]
    ) -> None:
        """The outputs, not the model the caller passed: a solve's per-timestep series
        arrive as the parquet handover and reach only the stored document."""
        git = _git_pair(tmp_path)
        git.projects.create(ProjectModel(name="acme"))
        created = git.networks.add(_solvable(), "v1")

        git.networks.update(
            KEY,
            SolveResult(
                RunAttempt(run_id="run-1", attempt_id="attempt-1"),
                _solved_handover(build_solved_handover),
            ),
            "run output",
            parent_version_id=created.version_id,
        )

        mirrored = JsonNetworkWarehouse(tmp_path).get_version(KEY)
        assert mirrored.network.status is NetworkStatus.SUCCEEDED
        assert _solved_values(mirrored.network) == (1.5, 2.5, 3.5)

    def test_a_successful_run_publishes_its_run_values_where_json_reads_them(
        self, tmp_path: Path, build_solved_handover: Callable[..., Any]
    ) -> None:
        git = _git_pair(tmp_path)
        git.projects.create(ProjectModel(name="acme"))
        created = git.networks.add(_solvable(), "v1")
        solved = build_solved_handover(
            run_values=[("measure", "capex", "Generator", "gas", "north", None, 10.0)]
        )

        git.networks.update(
            KEY,
            SolveResult(RunAttempt(run_id="run-1", attempt_id="attempt-1"), solved.handover),
            "run output",
            parent_version_id=created.version_id,
        )

        assert JsonNetworkWarehouse(tmp_path).list_run_value_names(KEY) == [
            RunValueName(RunValueKind.MEASURE, "capex")
        ]

    def test_a_solve_s_commit_names_its_run_values_file_as_every_earlier_release_did(
        self, tmp_path: Path, build_solved_handover: Callable[..., Any]
    ) -> None:
        # Arrange
        git = _git_pair(tmp_path)
        git.projects.create(ProjectModel(name="acme"))
        created = git.networks.add(_solvable(), "v1")
        solved = build_solved_handover(
            run_values=[("measure", "capex", "Generator", "gas", "north", None, 10.0)]
        )

        # Act
        info = git.networks.update(
            KEY,
            SolveResult(RunAttempt(run_id="run-1", attempt_id="attempt-1"), solved.handover),
            "run output",
            parent_version_id=created.version_id,
        )

        # Assert
        listed = _git._run_git(["ls-tree", "-r", "--name-only", info.version_id], cwd=tmp_path)
        assert "run_values.parquet" in {Path(line).name for line in listed.decode().splitlines()}

    def test_a_successful_run_a_person_overtook_leaves_the_json_record(
        self, tmp_path: Path, build_solved_handover: Callable[..., Any]
    ) -> None:
        git = _git_pair(tmp_path)
        git.projects.create(ProjectModel(name="acme"))
        solved_from = git.networks.add(_solvable(), "v1")
        git.networks.update(KEY, _solvable(components=(_bus("theirs"),)), "an edit while it ran")

        git.networks.update(
            KEY,
            SolveResult(
                RunAttempt(run_id="run-1", attempt_id="attempt-1"),
                _solved_handover(build_solved_handover),
            ),
            "run output",
            parent_version_id=solved_from.version_id,
        )

        mirrored = JsonNetworkWarehouse(tmp_path).get_version(KEY)
        assert [component.name for component in mirrored.network.components] == ["gas", "theirs"]
        assert mirrored.network.status is NetworkStatus.NOT_RUN
        assert _solved_values(mirrored.network) is None

    def test_deleting_a_network_removes_its_json_record(self, tmp_path: Path) -> None:
        git = _git_pair(tmp_path)
        git.projects.create(ProjectModel(name="acme"))
        git.networks.add(_network(), "v1")
        record = build_network_record_path(tmp_path, KEY.project, KEY.name)
        assert record.exists()

        git.networks.delete(KEY)

        assert not record.exists()
        assert list_series_directories(record) == []

    def test_a_project_created_through_git_is_readable_on_json(self, tmp_path: Path) -> None:
        git = _git_pair(tmp_path)

        git.projects.create(ProjectModel(name="acme", description="kept"))

        assert JsonProjectWarehouse(tmp_path, JsonNetworkWarehouse(tmp_path)).get(
            "acme"
        ).project.description == ("kept")

    def test_updating_a_project_moves_what_json_reads(self, tmp_path: Path) -> None:
        git = _git_pair(tmp_path)
        git.projects.create(ProjectModel(name="acme", description="first"))

        git.projects.update(ProjectModel(name="acme", description="second"))

        json_projects = JsonProjectWarehouse(tmp_path, JsonNetworkWarehouse(tmp_path))
        assert json_projects.get("acme").project.description == "second"

    def test_deleting_a_project_removes_its_json_record(self, tmp_path: Path) -> None:
        git = _git_pair(tmp_path)
        git.projects.create(ProjectModel(name="acme"))

        git.projects.delete("acme")

        json_projects = JsonProjectWarehouse(tmp_path, JsonNetworkWarehouse(tmp_path))
        assert not json_projects.exists("acme")

    def test_creating_the_unassigned_project_writes_its_record(self, tmp_path: Path) -> None:
        git = _git_pair(tmp_path)

        git.projects.create(ProjectModel(name=""))

        assert build_project_record_path(tmp_path, "").exists()

    def test_a_long_series_reaches_the_json_record_as_parquet(self, tmp_path: Path) -> None:
        values = tuple(float(index) for index in range(DEFAULT_MAX_INLINE_SERIES_LENGTH + 1))
        network = _network()
        network.timesteps = tuple(f"t{index}" for index in range(len(values)))
        generator = ComponentModel(name="gas", component_type="Generator")
        network.add_or_replace(generator)
        generator.set_parameter(Parameter(attribute="p", values=values), check_capability=False)
        git = _git_pair(tmp_path)
        git.projects.create(ProjectModel(name="acme"))

        git.networks.add(network, "v1")

        record = build_network_record_path(tmp_path, KEY.project, KEY.name)
        assert len(list_series_directories(record)) == 1
        stored = JsonNetworkWarehouse(tmp_path).get_version(KEY).network
        held = stored.find_component(ComponentKey(name="gas", component_type="Generator"))
        assert held is not None
        assert {
            parameter.attribute: tuple(parameter.values.tolist()) for parameter in held.parameters
        }["p"] == values

    def test_a_save_writes_its_long_series_once(self, tmp_path: Path) -> None:
        # Arrange
        git = _git_pair(tmp_path)
        git.projects.create(ProjectModel(name="acme"))
        written: list[Path] = []
        write = StoredSeries.write

        def counting_write(dataset: StoredSeries, *arguments: Any, **options: Any) -> None:
            written.append(dataset.location)
            write(dataset, *arguments, **options)

        # Act
        # Its own context: `undo` on the test's `monkeypatch` would also undo
        # `clear_registry`.
        with pytest.MonkeyPatch.context() as counting:
            counting.setattr(StoredSeries, "write", counting_write)
            git.networks.add(_build_long_series_network(), "v1")

        # Assert
        assert len(written) == 1, written

    def test_the_json_record_holds_the_partitions_the_commit_holds_byte_for_byte(
        self, tmp_path: Path
    ) -> None:
        # Arrange
        git = _git_pair(tmp_path)
        git.projects.create(ProjectModel(name="acme"))

        # Act
        git.networks.add(_build_long_series_network(_ROWS_DUCKDB_WRITES_IN_PARALLEL), "v1")

        # Assert
        current = GitJsonNetworkWarehouse.build_network_current_ref(
            encode_project_segment(KEY.project), encode_segment(KEY.name)
        )
        commit_sha = _git.find_ref_sha(tmp_path, current)
        assert commit_sha is not None
        committed = {
            path: _git.read_blob(tmp_path, blob_sha)
            for path, blob_sha in _git.list_blobs_under(tmp_path, commit_sha, "series")
        }
        [directory] = list_series_directories(
            build_network_record_path(tmp_path, KEY.project, KEY.name)
        )
        mirrored = {
            f"series/{file.relative_to(directory).as_posix()}": file.read_bytes()
            for file in directory.rglob("*.parquet")
        }
        assert committed
        assert mirrored == committed

    def test_the_json_record_carries_gits_creation_time(self, tmp_path: Path) -> None:
        git = _git_pair(tmp_path)
        git.projects.create(ProjectModel(name="acme"))
        git.networks.add(_network(), "v1")
        created_at = git.networks.get_record(KEY).created_at

        git.networks.update(KEY, _network(components=(_bus("b1"),)), "v2")

        assert JsonNetworkWarehouse(tmp_path).get_record(KEY).created_at == created_at

    def test_the_json_record_names_the_import_that_created_it(self, tmp_path: Path) -> None:
        # Arrange
        git = _git_pair(tmp_path)
        git.projects.create(ProjectModel(name="acme"))

        # Act
        git.networks.add(_network(), "Import iberia.nc", authoring_import_id="import-1")

        # Assert
        json_networks = JsonNetworkWarehouse(tmp_path)
        assert json_networks.list_versions(KEY)[0].authoring_import_id == "import-1"

    def test_the_json_record_names_the_workflow_step_that_created_it(self, tmp_path: Path) -> None:
        # Arrange
        step = AuthoringStep(workflow_run_id="workflow-run-1", step_key="save")
        git = _git_pair(tmp_path)
        git.projects.create(ProjectModel(name="acme"))

        # Act
        git.networks.add(_network(), "workflow save", authoring_step=step)

        # Assert
        assert JsonNetworkWarehouse(tmp_path).list_versions(KEY)[0].authoring_step == step

    def test_the_json_record_names_no_step_after_a_later_step_save(self, tmp_path: Path) -> None:
        # Arrange
        step = AuthoringStep(workflow_run_id="workflow-run-1", step_key="save")
        git = _git_pair(tmp_path)
        git.projects.create(ProjectModel(name="acme"))
        first = git.networks.add(_network(), "v1")

        # Act
        git.networks.update(
            KEY, StepSave(_network(), step), "workflow save", parent_version_id=first.version_id
        )

        # Assert
        assert JsonNetworkWarehouse(tmp_path).list_versions(KEY)[0].authoring_step is None

    def test_a_rejected_ref_write_writes_no_json_record(
        self, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
    ) -> None:
        git = GitJsonNetworkWarehouse(tmp_path)

        def rejected(root: Path, updates: list[_git.RefUpdate], **_: object) -> None:
            raise GitCommandError(["update-ref", "--stdin"], 1, "interrupted")

        monkeypatch.setattr(_git, "update_refs", rejected)

        with pytest.raises(GitCommandError):
            git._create_the_first_version(_network(), title="v1")

        monkeypatch.undo()
        assert not build_network_record_path(tmp_path, KEY.project, KEY.name).exists()

    def test_a_failed_mirror_write_fails_the_call(
        self, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
    ) -> None:
        def fails(path: Path, text: str) -> None:
            raise RuntimeError("disk full")

        monkeypatch.setattr(json_network_warehouse, "write_atomically", fails)
        git = GitJsonNetworkWarehouse(tmp_path)

        with pytest.raises(RuntimeError):
            git._create_the_first_version(_network(), title="v1")

        monkeypatch.undo()
        # Git already committed - the failure is the mirror's alone, and the caller
        # sees it rather than a silently stale mirror.
        assert git.exists(KEY)
        assert not build_network_record_path(tmp_path, KEY.project, KEY.name).exists()

    def test_updating_a_network_git_holds_without_a_json_record_writes_one(
        self, tmp_path: Path
    ) -> None:
        git = _git_pair(tmp_path)
        git.projects.create(ProjectModel(name="acme"))
        git.networks.add(_network(), "v1")
        JsonNetworkWarehouse(tmp_path).delete(KEY)
        assert not JsonNetworkWarehouse(tmp_path).exists(KEY)

        git.networks.update(KEY, _network(components=(_bus("b1"),)), "v2")

        stored = JsonNetworkWarehouse(tmp_path).get_version(KEY).network
        assert [component.name for component in stored.components] == ["b1"]

    def test_reconstructing_after_a_normal_update_finds_no_divergence(
        self, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
    ) -> None:
        # The live write path must record the same publish marker the migration
        # scan checks, or every reconstruction would mistake its own mirror for one
        # edited outside git and reconcile a phantom diff.
        git = _git_pair(tmp_path)
        git.projects.create(ProjectModel(name="acme"))
        git.networks.add(_network(), "v1")
        git.networks.update(KEY, _network(components=(_bus("b1"),)), "v2")

        def fails(*args: object, **kwargs: object) -> None:
            raise AssertionError("an unchanged mirror should not be reloaded")

        monkeypatch.setattr(StoredNetwork, "load", fails)

        reconstructed = GitJsonNetworkWarehouse(tmp_path)

        assert len(reconstructed.list_versions(KEY)) == 2

    def test_a_failed_mirror_removal_leaves_the_network_undeleted(
        self, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
    ) -> None:
        git = _git_pair(tmp_path)
        git.projects.create(ProjectModel(name="acme"))
        git.networks.add(_network(), "v1")
        record = build_network_record_path(tmp_path, KEY.project, KEY.name)
        assert record.exists()

        def fails(self: JsonNetworkWarehouse, path: Path, key: NetworkKey) -> None:
            raise RuntimeError("disk full")

        monkeypatch.setattr(JsonNetworkWarehouse, "_delete_held_record", fails)
        with pytest.raises(RuntimeError):
            git.networks.delete(KEY)
        monkeypatch.undo()
        # The mirror removal is what failed, so git must not have moved either -
        # otherwise a loose file with no ref left behind would read as a brand
        # new record on the next construction, resurrecting what was deleted.
        assert git.networks.exists(KEY)
        assert record.exists()

        git.networks.delete(KEY)

        assert not git.networks.exists(KEY)
        assert not record.exists()

    def test_a_failed_mirror_removal_leaves_the_project_undeleted(
        self, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
    ) -> None:
        git = _git_pair(tmp_path)
        git.projects.create(ProjectModel(name="acme"))
        record = build_project_record_path(tmp_path, "acme")
        assert record.exists()

        def fails(self: JsonProjectWarehouse, name: str) -> None:
            raise RuntimeError("disk full")

        monkeypatch.setattr(JsonProjectWarehouse, "delete", fails)
        with pytest.raises(RuntimeError):
            git.projects.delete("acme")
        monkeypatch.undo()
        assert git.projects.exists("acme")
        assert record.exists()

        git.projects.delete("acme")

        assert not git.projects.exists("acme")
        assert not record.exists()


def _fail_the_next_mirror_write(monkeypatch: pytest.MonkeyPatch) -> None:
    """Land a git write whose mirror publish does not follow it: the ref moves, the
    mirror file keeps the previous version, and no marker is recorded for the new tip.
    """

    def fails(path: Path, text: str) -> None:
        raise RuntimeError("disk full")

    monkeypatch.setattr(json_network_warehouse, "write_atomically", fails)


def _strip_the_mirror(root: Path, key: NetworkKey | None = None) -> None:
    """Leave the root looking as a git warehouse written before the mirror existed:
    git holds everything and there is no JSON record and no publish marker at all."""
    refs = [_git.build_project_mirror_ref(encode_project_segment("acme"))]
    build_project_record_path(root, "acme").unlink()
    if key is not None:
        refs.append(
            _git.build_network_mirror_ref(
                encode_project_segment(key.project), encode_segment(key.name)
            )
        )
        build_network_record_path(root, key.project, key.name).unlink()
    _git.delete_refs(root, refs)


class TestAMirrorRecordThatWentMissing:
    """The other half of "the newest edit wins": a record git published a mirror for
    and can no longer find one is a delete made under NON_VERSIONED, reconciled by
    removing it from git. A record git holds that was never mirrored at all - a root
    written before the mirror existed - is the opposite, and is backfilled instead.
    The publish marker is what tells the two apart.
    """

    def test_a_network_deleted_on_json_is_removed_from_git(self, tmp_path: Path) -> None:
        git = _git_pair(tmp_path)
        git.projects.create(ProjectModel(name="acme"))
        git.networks.add(_network(), "v1")
        JsonNetworkWarehouse(tmp_path).delete(KEY)

        assert not _git_pair(tmp_path).networks.exists(KEY)

    def test_the_deleted_networks_versions_go_with_it(self, tmp_path: Path) -> None:
        git = _git_pair(tmp_path)
        git.projects.create(ProjectModel(name="acme"))
        git.networks.add(_network(), "v1")
        git.networks.update(KEY, _network(components=(_bus("b1"),)), "v2")
        JsonNetworkWarehouse(tmp_path).delete(KEY)

        back = _git_pair(tmp_path)
        back.networks.add(_network(), "created again")

        # Not three: a version ref left behind would read as history this record
        # never had, authored by the incarnation that was deleted.
        assert len(back.networks.list_versions(KEY)) == 1

    def test_a_project_deleted_on_json_is_removed_from_git(self, tmp_path: Path) -> None:
        git = _git_pair(tmp_path)
        git.projects.create(ProjectModel(name="acme"))
        JsonProjectWarehouse(tmp_path, JsonNetworkWarehouse(tmp_path)).delete("acme")

        assert not _git_pair(tmp_path).projects.exists("acme")

    def test_a_project_whose_networks_remain_is_kept(self, tmp_path: Path) -> None:
        """Removing it would leave those networks under a project that no longer
        exists - a state NetworkWarehouse.add itself refuses to create."""
        git = _git_pair(tmp_path)
        git.projects.create(ProjectModel(name="acme"))
        git.networks.add(_network(), "v1")
        build_project_record_path(tmp_path, "acme").unlink()

        back = _git_pair(tmp_path)

        assert back.projects.exists("acme")
        assert back.networks.exists(KEY)

    def test_a_project_kept_for_its_networks_is_republished(self, tmp_path: Path) -> None:
        """Keeping it in git is only half the repair. The mirror is the side that lost
        the record, and leaving it lost is the very state the keep-it rule exists to
        avoid - a network under a project that is not there - only on the other
        backend. A NON_VERSIONED delete cannot reach this state itself, since it
        refuses a project that holds networks, so the record went some other way and
        publishing it back is what makes the two agree again.
        """
        git = _git_pair(tmp_path)
        git.projects.create(ProjectModel(name="acme", description="kept"))
        git.networks.add(_network(), "v1")
        build_project_record_path(tmp_path, "acme").unlink()

        _git_pair(tmp_path)

        json_projects = JsonProjectWarehouse(tmp_path, JsonNetworkWarehouse(tmp_path))
        assert json_projects.exists("acme")
        assert json_projects.get("acme").project.description == "kept"

    def test_an_unavailable_mirror_root_does_not_delete_git_records(
        self, tmp_path: Path, caplog: pytest.LogCaptureFixture
    ) -> None:
        git = _git_pair(tmp_path)
        git.projects.create(ProjectModel(name="acme"))
        git.networks.add(_network(), "v1")
        rmtree(tmp_path / "projects")

        with caplog.at_level(logging.ERROR):
            back = _git_pair(tmp_path)

        assert back.projects.exists("acme")
        assert back.networks.exists(KEY)
        assert sum("mirror root" in record.message for record in caplog.records) == 2

    def test_an_unavailable_root_keeps_a_marked_project_a_backfill_recreated_it_for(
        self, tmp_path: Path
    ) -> None:
        """The two passes must not read each other's writes as evidence. Backfilling
        an unmarked network recreates the mirror tree, and a project the tree's absence
        was protecting would then read as a confirmed deletion - so what is checked is
        the *record's own* directory, which no other record's backfill can create.
        A JSON delete unlinks the file and leaves that directory, so a real deletion is
        still told apart from a tree that is gone.
        """
        git = _git_pair(tmp_path)
        git.projects.create(ProjectModel(name="acme"))
        git.networks.add(_network(), "v1")
        git.projects.create(ProjectModel(name="untouched"))
        # The network looks legacy - published to git before markers existed - while
        # the two projects were both published by this warehouse.
        _git.delete_refs(
            tmp_path,
            [
                _git.build_network_mirror_ref(
                    encode_project_segment(KEY.project), encode_segment(KEY.name)
                )
            ],
        )
        rmtree(tmp_path / "projects")

        back = _git_pair(tmp_path)

        # The unmarked network backfills, which recreates `projects/`...
        assert JsonNetworkWarehouse(tmp_path).exists(KEY)
        # ...and neither project is read as deleted off the back of it.
        assert back.projects.exists("untouched")
        assert back.projects.exists("acme")

    def test_a_root_that_was_never_mirrored_is_backfilled_with_no_mirror_tree(
        self, tmp_path: Path
    ) -> None:
        """A git root written before the mirror existed has no ``projects`` tree at
        all - the JSON adapter never wrote one - which the directory alone cannot tell
        from the unavailable volume above. The publish marker is what separates them:
        no marker means this warehouse never published here, so writing the mirror can
        lose nothing, and refusing to write it strands the record where NON_VERSIONED
        will never read it.
        """
        git = _git_pair(tmp_path)
        git.projects.create(ProjectModel(name="acme", description="kept"))
        git.networks.add(_network(components=(_bus("b1"),)), "v1")
        _strip_the_mirror(tmp_path, KEY)
        rmtree(tmp_path / "projects")

        _git_pair(tmp_path)

        json_networks = JsonNetworkWarehouse(tmp_path)
        stored = json_networks.get_version(KEY).network
        assert [component.name for component in stored.components] == ["b1"]
        assert (
            JsonProjectWarehouse(tmp_path, json_networks).get("acme").project.description == "kept"
        )

    def test_a_root_that_was_never_mirrored_logs_no_error(
        self, tmp_path: Path, caplog: pytest.LogCaptureFixture
    ) -> None:
        git = _git_pair(tmp_path)
        git.projects.create(ProjectModel(name="acme"))
        git.networks.add(_network(), "v1")
        _strip_the_mirror(tmp_path, KEY)
        rmtree(tmp_path / "projects")

        # Act
        with caplog.at_level(logging.DEBUG):
            _git_pair(tmp_path)

        # Assert
        assert [record for record in caplog.records if record.levelno >= logging.ERROR] == []

    def test_a_network_git_holds_with_no_marker_is_mirrored_instead(self, tmp_path: Path) -> None:
        git = _git_pair(tmp_path)
        git.projects.create(ProjectModel(name="acme"))
        git.networks.add(_network(components=(_bus("b1"),)), "v1")
        _strip_the_mirror(tmp_path, KEY)

        _git_pair(tmp_path)

        stored = JsonNetworkWarehouse(tmp_path).get_version(KEY).network
        assert [component.name for component in stored.components] == ["b1"]

    def test_the_backfilled_record_keeps_gits_creation_time(self, tmp_path: Path) -> None:
        git = _git_pair(tmp_path)
        git.projects.create(ProjectModel(name="acme"))
        git.networks.add(_network(), "v1")
        created_at = git.networks.get_record(KEY).created_at
        _strip_the_mirror(tmp_path, KEY)

        _git_pair(tmp_path)

        assert JsonNetworkWarehouse(tmp_path).get_record(KEY).created_at == created_at

    def test_the_backfilled_record_names_the_import_that_created_it(self, tmp_path: Path) -> None:
        # Arrange
        git = _git_pair(tmp_path)
        git.projects.create(ProjectModel(name="acme"))
        git.networks.add(_network(), "Import iberia.nc", authoring_import_id="import-1")
        _strip_the_mirror(tmp_path, KEY)

        # Act
        _git_pair(tmp_path)

        # Assert
        json_networks = JsonNetworkWarehouse(tmp_path)
        assert json_networks.list_versions(KEY)[0].authoring_import_id == "import-1"

    def test_the_backfilled_record_names_the_workflow_step_that_created_it(
        self, tmp_path: Path
    ) -> None:
        # Arrange
        step = AuthoringStep(workflow_run_id="workflow-run-1", step_key="save")
        git = _git_pair(tmp_path)
        git.projects.create(ProjectModel(name="acme"))
        git.networks.add(_network(), "workflow save", authoring_step=step)
        _strip_the_mirror(tmp_path, KEY)

        # Act
        _git_pair(tmp_path)

        # Assert
        assert JsonNetworkWarehouse(tmp_path).list_versions(KEY)[0].authoring_step == step

    def test_a_project_git_holds_with_no_marker_is_mirrored_instead(self, tmp_path: Path) -> None:
        git = _git_pair(tmp_path)
        git.projects.create(ProjectModel(name="acme", description="kept"))
        _strip_the_mirror(tmp_path)

        _git_pair(tmp_path)

        json_projects = JsonProjectWarehouse(tmp_path, JsonNetworkWarehouse(tmp_path))
        assert json_projects.get("acme").project.description == "kept"

    def test_a_backfilled_record_is_not_committed_again(self, tmp_path: Path) -> None:
        """Writing the mirror leaves a marker like any other publish, so the forward
        scan reads it as unchanged rather than as an edit to reconcile."""
        git = _git_pair(tmp_path)
        git.projects.create(ProjectModel(name="acme"))
        git.networks.add(_network(), "v1")
        _strip_the_mirror(tmp_path, KEY)

        _git_pair(tmp_path)
        back = _git_pair(tmp_path)

        assert len(back.networks.list_versions(KEY)) == 1

    def test_a_mirror_update_that_failed_is_republished(
        self, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
    ) -> None:
        """Git moved but the mirror write did not land, so the marker still names the
        version before it. The mirror file is untouched, so the forward scan has
        nothing to import - only the marker naming a tip that is no longer current
        says the publish never completed."""
        git = _git_pair(tmp_path)
        git.projects.create(ProjectModel(name="acme"))
        git.networks.add(_network(components=(_bus("v1"),)), "v1")
        _fail_the_next_mirror_write(monkeypatch)
        with pytest.raises(RuntimeError):
            git.networks.update(KEY, _network(components=(_bus("v2"),)), "v2")
        monkeypatch.undo()

        _git_pair(tmp_path)

        stored = JsonNetworkWarehouse(tmp_path).get_version(KEY).network
        assert [component.name for component in stored.components] == ["v2"]

    def test_republishing_commits_no_new_version(
        self, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
    ) -> None:
        """Git is already right - it is the mirror that was behind. Committing the
        stale mirror as a new version would undo the edit git kept."""
        git = _git_pair(tmp_path)
        git.projects.create(ProjectModel(name="acme"))
        git.networks.add(_network(components=(_bus("v1"),)), "v1")
        _fail_the_next_mirror_write(monkeypatch)
        with pytest.raises(RuntimeError):
            git.networks.update(KEY, _network(components=(_bus("v2"),)), "v2")
        monkeypatch.undo()

        back = _git_pair(tmp_path)

        assert len(back.networks.list_versions(KEY)) == 2
        assert [c.name for c in back.networks.get_version(KEY).network.components] == ["v2"]

    def test_an_edit_made_under_non_versioned_still_wins_over_a_stale_marker(
        self, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
    ) -> None:
        """Both sides moved since the marker: git has an edit whose publish failed,
        and the mirror has one made directly. The mirror's is the newer human edit,
        so it is imported as a new version rather than overwritten by git's."""
        git = _git_pair(tmp_path)
        git.projects.create(ProjectModel(name="acme"))
        git.networks.add(_network(components=(_bus("v1"),)), "v1")
        _fail_the_next_mirror_write(monkeypatch)
        with pytest.raises(RuntimeError):
            git.networks.update(KEY, _network(components=(_bus("v2"),)), "v2")
        monkeypatch.undo()
        JsonNetworkWarehouse(tmp_path).update(
            KEY, _network(components=(_bus("edited_here"),)), "direct"
        )

        back = _git_pair(tmp_path)

        assert [c.name for c in back.networks.get_version(KEY).network.components] == [
            "edited_here"
        ]
        assert [
            component.name
            for component in JsonNetworkWarehouse(tmp_path).get_version(KEY).network.components
        ] == ["edited_here"]

    def test_a_project_update_that_failed_is_republished(
        self, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
    ) -> None:
        git = _git_pair(tmp_path)
        git.projects.create(ProjectModel(name="acme", description="first"))

        def fails(path: Path, text: str) -> None:
            raise RuntimeError("disk full")

        monkeypatch.setattr(json_project_warehouse, "write_atomically", fails)
        with pytest.raises(RuntimeError):
            git.projects.update(ProjectModel(name="acme", description="second"))
        monkeypatch.undo()

        reopened = _git_pair(tmp_path)

        json_projects = JsonProjectWarehouse(tmp_path, JsonNetworkWarehouse(tmp_path))
        assert json_projects.get("acme").project.description == "second"
        assert json_projects.get("acme") == reopened.projects.get("acme")

    def test_a_long_series_survives_the_backfill(self, tmp_path: Path) -> None:
        values = _seed_a_long_series(tmp_path)

        _git_pair(tmp_path)

        stored = JsonNetworkWarehouse(tmp_path).get_version(KEY).network
        held = stored.find_component(ComponentKey(name="gas", component_type="Generator"))
        assert held is not None
        assert {
            parameter.attribute: tuple(parameter.values.tolist()) for parameter in held.parameters
        }["p"] == values

    def test_the_backfill_decodes_no_partition(self, tmp_path: Path) -> None:
        """`StoredSeries.read` is the only route a stored number takes into Python, so
        refusing it is what proves the backfill copies parquet to parquet. Reading the
        version instead built a whole `NetworkModel`, which is 31 MB of floats for ten
        generators over a year of hours."""
        values = _seed_a_long_series(tmp_path)

        def _refuse(dataset: StoredSeries) -> dict[SeriesIdentity, FloatArray]:
            raise AssertionError("a backfill must decode no partition")

        # Its own context, not the test's `monkeypatch`: `undo` on that one would also
        # undo `clear_registry`, and the read below would then build a typed component.
        with pytest.MonkeyPatch.context() as refusing:
            refusing.setattr(StoredSeries, "read", _refuse)
            _git_pair(tmp_path)

        stored = JsonNetworkWarehouse(tmp_path).get_version(KEY).network
        held = stored.find_component(ComponentKey(name="gas", component_type="Generator"))
        assert held is not None
        assert {
            parameter.attribute: tuple(parameter.values.tolist()) for parameter in held.parameters
        }["p"] == values


_ROWS_DUCKDB_WRITES_IN_PARALLEL = 200_000
"""Per series, over four series: enough rows that two writes of them give different
bytes, which a save that wrote its partitions twice would show."""


def _build_long_series_network(length: int = DEFAULT_MAX_INLINE_SERIES_LENGTH + 1) -> NetworkModel:
    values = tuple(index / 7 for index in range(length))
    network = _network()
    network.timesteps = tuple(f"t{index}" for index in range(len(values)))
    for name in ("gas", "wind", "solar", "hydro"):
        generator = ComponentModel(name=name, component_type="Generator")
        network.add_or_replace(generator)
        generator.set_parameter(Parameter(attribute="p", values=values), check_capability=False)
    return network


def _seed_a_long_series(root: Path) -> tuple[float, ...]:
    """A git record holding one series too long for its document, and no mirror."""
    values = tuple(float(index) for index in range(DEFAULT_MAX_INLINE_SERIES_LENGTH + 1))
    network = _network()
    network.timesteps = tuple(f"t{index}" for index in range(len(values)))
    generator = ComponentModel(name="gas", component_type="Generator")
    network.add_or_replace(generator)
    generator.set_parameter(Parameter(attribute="p", values=values), check_capability=False)
    git = _git_pair(root)
    git.projects.create(ProjectModel(name="acme"))
    git.networks.add(network, "v1")
    _strip_the_mirror(root, KEY)
    return values


def test_a_project_written_through_git_reads_the_same_stamps_through_json(
    tmp_path: Path,
) -> None:
    # Arrange
    written = _git_pair(tmp_path).projects.create(ProjectModel(name="acme"))

    # Act
    read = _json_pair(tmp_path).projects.get("acme")

    # Assert
    assert read.created_at == written.created_at
    assert read.updated_at == written.updated_at


RENAMED = NetworkKey(project="zenith", name="baseline")
LONG_AGO = datetime(2000, 1, 1, tzinfo=UTC)


def _seed_a_project_to_rename(root: Path) -> Pair:
    git = _git_pair(root)
    git.projects.create(ProjectModel(name="acme", description="2030 pathways"))
    git.networks.add(_solvable(components=(_bus("b1"),)), "v1")
    return git


def _list_every_warehouse_ref(root: Path) -> list[tuple[str, str]]:
    return _git.list_refs(root, f"{_git.REF_ROOT}/")


class TestAGitRenameReadsBackThroughJson:
    def test_the_project_reads_back_under_its_new_name(self, tmp_path: Path) -> None:
        # Arrange
        git = _seed_a_project_to_rename(tmp_path)

        # Act
        renamed = git.projects.rename("acme", "zenith")

        # Assert
        non_versioned = _json_pair(tmp_path)
        assert non_versioned.projects.get("zenith") == renamed
        assert not non_versioned.projects.exists("acme")

    def test_the_network_reads_back_under_its_new_key_with_its_version_id(
        self, tmp_path: Path
    ) -> None:
        # Arrange
        git = _seed_a_project_to_rename(tmp_path)
        before = JsonNetworkWarehouse(tmp_path).get_version(KEY).version.version_id

        # Act
        git.projects.rename("acme", "zenith")

        # Assert
        non_versioned = _json_pair(tmp_path)
        moved = non_versioned.networks.get_version(RENAMED)
        assert moved.version.version_id == before
        assert [component.name for component in moved.network.components] == ["b1", "gas"]
        assert non_versioned.networks.list() == [RENAMED]

    def test_the_json_adapter_resolves_the_alias(self, tmp_path: Path) -> None:
        # Arrange
        git = _seed_a_project_to_rename(tmp_path)

        # Act
        git.projects.rename("acme", "zenith")

        # Assert
        assert _json_pair(tmp_path).projects.find_renamed_project("acme", as_of=LONG_AGO) == (
            "zenith"
        )

    def test_a_second_construction_imports_nothing(
        self, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
    ) -> None:
        # Arrange
        git = _seed_a_project_to_rename(tmp_path)
        git.projects.rename("acme", "zenith")
        before = _list_every_warehouse_ref(tmp_path)

        def fails(*args: object, **kwargs: object) -> None:
            raise AssertionError("an unchanged mirror should not be reloaded")

        monkeypatch.setattr(StoredNetwork, "load", fails)

        # Act
        _git_pair(tmp_path)

        # Assert
        assert _list_every_warehouse_ref(tmp_path) == before


class TestARenameMadeUnderNonVersioned:
    def test_git_resolves_its_alias(self, tmp_path: Path) -> None:
        # Arrange
        non_versioned = _json_pair(tmp_path)
        non_versioned.projects.create(ProjectModel(name="acme"))
        non_versioned.projects.rename("acme", "zenith")

        # Act
        git = _git_pair(tmp_path)

        # Assert
        assert git.projects.find_renamed_project("acme", as_of=LONG_AGO) == "zenith"

    def test_a_second_construction_writes_the_alias_nowhere_again(self, tmp_path: Path) -> None:
        # Arrange
        non_versioned = _json_pair(tmp_path)
        non_versioned.projects.create(ProjectModel(name="acme"))
        non_versioned.projects.rename("acme", "zenith")
        _git_pair(tmp_path)
        before = _list_every_warehouse_ref(tmp_path)

        # Act
        _git_pair(tmp_path)

        # Assert
        assert _list_every_warehouse_ref(tmp_path) == before
