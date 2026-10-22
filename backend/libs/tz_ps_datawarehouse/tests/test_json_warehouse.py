"""Contract tests for JsonNetworkWarehouse / JsonProjectWarehouse.

This adapter keeps one version, so the Protocol's version-history surface has
no second version to operate over; json_network_warehouse.py's module docstring
says what each of those methods does under that constraint.
"""

from __future__ import annotations

import json
import os
import time
from collections.abc import Callable
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import Any

import pytest
from tz_ps_datawarehouse import (
    CorruptRecordError,
    LastVersionError,
    NetworkAlreadyExistsError,
    NetworkNotFoundError,
    ProjectAlreadyExistsError,
    ProjectHasNetworksError,
    ProjectNotFoundError,
    ReservedProjectError,
    SolveResult,
    VersionNotFoundError,
)
from tz_ps_datawarehouse.adapters.outbound.git_document_store import (
    _json_rename,
    json_network_warehouse,
)
from tz_ps_datawarehouse.adapters.outbound.git_document_store._paths import (
    build_network_record_path,
    build_project_record_path,
    discard_series_except,
    list_network_record_paths,
    list_project_record_paths,
    list_series_directories,
)
from tz_ps_datawarehouse.adapters.outbound.git_document_store.json_network_warehouse import (
    JsonNetworkWarehouse,
)
from tz_ps_datawarehouse.adapters.outbound.git_document_store.json_project_warehouse import (
    JsonProjectWarehouse,
)
from tz_ps_datawarehouse.config import DEFAULT_MAX_INLINE_SERIES_LENGTH
from tz_ps_models import (
    ComponentKey,
    ComponentModel,
    NetworkKey,
    NetworkModel,
    Parameter,
    ProjectModel,
    RunAttempt,
    VersionId,
)

KEY = NetworkKey(project="acme", name="baseline")


def _network(project: str = "acme", name: str = "baseline") -> NetworkModel:
    return NetworkModel(project_name=project, name=name, framework_name="pypsa")


def _long_values(offset: float = 0.0) -> tuple[float, ...]:
    return tuple(float(index) + offset for index in range(DEFAULT_MAX_INLINE_SERIES_LENGTH + 1))


def _network_with_a_long_series(values: tuple[float, ...] | None = None) -> NetworkModel:
    held = values if values is not None else _long_values()
    network = _network()
    network.timesteps = tuple(f"t{index}" for index in range(len(held)))
    generator = ComponentModel(name="gas", component_type="Generator")
    network.add_or_replace(generator)
    generator.set_parameter(Parameter(attribute="p", values=held), check_capability=False)
    return network


def _project(name: str = "acme", description: str = "") -> ProjectModel:
    return ProjectModel(name=name, description=description)


@pytest.fixture(autouse=True)
def clear_registry(monkeypatch: pytest.MonkeyPatch) -> None:
    """Isolate each test from module-level Framework registry state.

    Unlike the in-memory fake, this adapter genuinely round-trips a network
    through JSON, so a stored "Bus" component is rebuilt via whichever
    framework is registered for "pypsa" at read time. If some other test
    file already imported tz_ps_pypsa (a permanent, process-wide import-time
    side effect that registers a real PyPSAFramework), a bare ComponentModel
    would come back as a fully-typed PyPSA Bus instead - so tests here must
    not depend on ambient registry state left by test order.
    """
    monkeypatch.setattr("tz_ps_models.framework._frameworks", {})


@pytest.fixture()
def network_warehouse(tmp_path: Path) -> JsonNetworkWarehouse:
    return JsonNetworkWarehouse(tmp_path)


@pytest.fixture()
def project_warehouse(
    tmp_path: Path, network_warehouse: JsonNetworkWarehouse
) -> JsonProjectWarehouse:
    return JsonProjectWarehouse(tmp_path, network_warehouse)


class TestProjectCreate:
    def test_create_stores_the_project(self, project_warehouse: JsonProjectWarehouse) -> None:
        project_warehouse.create(_project(description="Acme's networks"))
        assert project_warehouse.get("acme").project.description == "Acme's networks"

    def test_create_twice_raises_already_exists(
        self, project_warehouse: JsonProjectWarehouse
    ) -> None:
        project_warehouse.create(_project())
        with pytest.raises(ProjectAlreadyExistsError):
            project_warehouse.create(_project())

    def test_create_writes_a_json_file_under_the_root(
        self, tmp_path: Path, project_warehouse: JsonProjectWarehouse
    ) -> None:
        project_warehouse.create(_project())
        files = [
            path
            for path in list_project_record_paths(tmp_path)
            if path.parent.name.startswith("acme-")
        ]
        assert len(files) == 1

    def test_a_path_traversal_name_is_stored_inside_the_root(
        self, tmp_path: Path, project_warehouse: JsonProjectWarehouse
    ) -> None:
        # A backslash, not a slash: the models refuse a "/" in a project name, and a
        # backslash traverses on Windows, so this is the traversal shape that survives.
        traversal = "..\\escape"
        project_warehouse.create(ProjectModel(name=traversal))
        written = list_project_record_paths(tmp_path)
        assert {file.parent.parent for file in written} == {tmp_path / "projects"}
        assert project_warehouse.get(traversal).project.name == traversal

    def test_refuses_creating_the_unassigned_project_explicitly(
        self, project_warehouse: JsonProjectWarehouse
    ) -> None:
        with pytest.raises(ReservedProjectError):
            project_warehouse.create(_project(name="", description="catch-all"))
        assert project_warehouse.get("").project.description == ""


class TestProjectEnvelope:
    def test_create_writes_both_stamps_beside_the_project(
        self, tmp_path: Path, project_warehouse: JsonProjectWarehouse
    ) -> None:
        # Act
        project_warehouse.create(_project(description="2030 pathways"))

        # Assert
        stored = json.loads(build_project_record_path(tmp_path, "acme").read_text())
        assert set(stored) == {"created_at", "updated_at", "project"}
        assert stored["project"] == {"name": "acme", "description": "2030 pathways"}
        assert stored["created_at"] == stored["updated_at"]
        assert datetime.fromisoformat(stored["created_at"]).utcoffset() == timedelta(0)

    def test_update_moves_updated_at_and_not_created_at(
        self, tmp_path: Path, project_warehouse: JsonProjectWarehouse
    ) -> None:
        # Arrange
        path = build_project_record_path(tmp_path, "acme")
        project_warehouse.create(_project())
        created = json.loads(path.read_text())
        time.sleep(0.01)

        # Act
        project_warehouse.update(_project(description="2035 pathways"))

        # Assert
        updated = json.loads(path.read_text())
        assert updated["created_at"] == created["created_at"]
        assert datetime.fromisoformat(updated["updated_at"]) > datetime.fromisoformat(
            created["updated_at"]
        )

    def test_an_envelope_with_an_unknown_key_is_corrupt(
        self, tmp_path: Path, project_warehouse: JsonProjectWarehouse
    ) -> None:
        # Arrange
        project_warehouse.create(_project())
        path = build_project_record_path(tmp_path, "acme")
        stored = json.loads(path.read_text())
        stored["stray"] = 1
        path.write_text(json.dumps(stored))

        # Act / Assert
        with pytest.raises(CorruptRecordError):
            project_warehouse.get("acme")

    def test_a_pre_envelope_file_reads_back(
        self, tmp_path: Path, project_warehouse: JsonProjectWarehouse
    ) -> None:
        # Arrange
        path = build_project_record_path(tmp_path, "acme")
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(_project(description="kept").model_dump_json())

        # Act
        found = project_warehouse.get("acme")

        # Assert
        assert found.project == _project(description="kept")

    def test_an_update_rewrites_a_pre_envelope_file_into_an_envelope(
        self, tmp_path: Path, project_warehouse: JsonProjectWarehouse
    ) -> None:
        # Arrange
        path = build_project_record_path(tmp_path, "acme")
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(_project().model_dump_json())
        touched = datetime(2024, 1, 1, tzinfo=UTC)
        os.utime(path, (touched.timestamp(), touched.timestamp()))

        # Act
        project_warehouse.update(_project(description="2035 pathways"))

        # Assert
        stored = json.loads(path.read_text())
        assert set(stored) == {"created_at", "updated_at", "project"}
        assert stored["project"] == {"name": "acme", "description": "2035 pathways"}
        assert datetime.fromisoformat(stored["created_at"]) == touched
        assert datetime.fromisoformat(stored["updated_at"]) > touched


class TestCaseSensitivity:
    """Names are case-sensitive, and behave the same on a case-insensitive
    filesystem (NTFS, APFS) as on a case-sensitive one: the encoder emits no
    uppercase, so two spellings never contend for one file.
    """

    def test_case_only_variants_are_separate_projects(
        self, project_warehouse: JsonProjectWarehouse
    ) -> None:
        project_warehouse.create(_project(name="acme", description="lower"))
        project_warehouse.create(_project(name="Acme", description="upper"))
        assert project_warehouse.get("acme").project.description == "lower"
        assert project_warehouse.get("Acme").project.description == "upper"

    def test_a_project_is_not_found_under_a_different_case(
        self, project_warehouse: JsonProjectWarehouse
    ) -> None:
        project_warehouse.create(_project(name="acme"))
        assert not project_warehouse.exists("Acme")
        with pytest.raises(ProjectNotFoundError):
            project_warehouse.get("Acme")

    def test_case_only_network_variants_are_separate_networks(
        self, project_warehouse: JsonProjectWarehouse, network_warehouse: JsonNetworkWarehouse
    ) -> None:
        project_warehouse.create(_project())
        network_warehouse.add(_network(name="baseline"), "v1")
        network_warehouse.add(_network(name="Baseline"), "v1")
        assert {key.name for key in network_warehouse.list("acme")} == {"baseline", "Baseline"}

    def test_a_network_is_not_found_under_a_different_case(
        self,
        project_warehouse: JsonProjectWarehouse,
        network_warehouse: JsonNetworkWarehouse,
    ) -> None:
        project_warehouse.create(_project())
        network_warehouse.add(_network(name="baseline"), "v1")
        key = NetworkKey(project="acme", name="Baseline")
        assert not network_warehouse.exists(key)
        with pytest.raises(NetworkNotFoundError):
            network_warehouse.get_version(key)

    def test_list_reports_the_exact_stored_names_not_the_slugs(
        self, project_warehouse: JsonProjectWarehouse, network_warehouse: JsonNetworkWarehouse
    ) -> None:
        # The filename is a lossy slug, so these names can only come from the
        # file bodies: "a:b" and "a_b" share a slug, and "Baseline" is lowercased.
        project_warehouse.create(_project(name="acme"))
        for name in ["a:b", "a_b", "Baseline"]:
            network_warehouse.add(_network(name=name), "v1")
        assert {key.name for key in network_warehouse.list("acme")} == {"a:b", "a_b", "Baseline"}
        assert {key.name for key in network_warehouse.list()} == {"a:b", "a_b", "Baseline"}


class TestProjectUpdate:
    def test_update_changes_description(self, project_warehouse: JsonProjectWarehouse) -> None:
        project_warehouse.create(_project(description="Original"))
        project_warehouse.update(_project(description="Updated"))
        assert project_warehouse.get("acme").project.description == "Updated"

    def test_update_unknown_project_raises(self, project_warehouse: JsonProjectWarehouse) -> None:
        with pytest.raises(ProjectNotFoundError):
            project_warehouse.update(_project())


class TestProjectGet:
    def test_get_returns_the_record(self, project_warehouse: JsonProjectWarehouse) -> None:
        project_warehouse.create(_project(description="Acme's networks"))
        assert project_warehouse.get("acme").project == _project(description="Acme's networks")

    def test_get_unknown_project_raises(self, project_warehouse: JsonProjectWarehouse) -> None:
        with pytest.raises(ProjectNotFoundError):
            project_warehouse.get("acme")

    def test_get_treats_a_path_traversal_name_as_an_ordinary_missing_project(
        self, project_warehouse: JsonProjectWarehouse
    ) -> None:
        with pytest.raises(ProjectNotFoundError):
            project_warehouse.get("../../etc/passwd")

    def test_auto_creates_the_unassigned_project_on_first_get(
        self, project_warehouse: JsonProjectWarehouse
    ) -> None:
        # "" is never explicitly created, yet get() succeeds and materializes it.
        record = project_warehouse.get("")
        assert record.project.name == ""
        assert record.project.description == ""

    def test_auto_created_unassigned_project_persists(
        self, project_warehouse: JsonProjectWarehouse
    ) -> None:
        project_warehouse.get("")
        assert project_warehouse.get("").project.name == ""

    def test_a_create_that_lands_first_is_not_overwritten_by_the_read_that_missed_it(
        self, project_warehouse: JsonProjectWarehouse
    ) -> None:
        # get() finds "" absent before it takes the lock, so the materialize behind it
        # is what a write landing in between has to survive. Driven directly, because
        # the two cannot be interleaved from outside.
        stamped = datetime.now(UTC)
        project_warehouse._write_record(
            _project(name="", description="catch-all"), created_at=stamped, updated_at=stamped
        )

        materialized = project_warehouse._create_unassigned_project(
            project_warehouse._build_record_path("")
        )

        assert materialized.project.description == "catch-all"


class TestProjectDelete:
    def test_delete_removes_the_record(self, project_warehouse: JsonProjectWarehouse) -> None:
        project_warehouse.create(_project())
        project_warehouse.delete("acme")
        assert not project_warehouse.exists("acme")

    def test_delete_unknown_project_raises(self, project_warehouse: JsonProjectWarehouse) -> None:
        with pytest.raises(ProjectNotFoundError):
            project_warehouse.delete("acme")

    def test_delete_refuses_when_networks_exist(
        self, project_warehouse: JsonProjectWarehouse, network_warehouse: JsonNetworkWarehouse
    ) -> None:
        project_warehouse.create(_project())
        network_warehouse.add(_network(), "v1")
        with pytest.raises(ProjectHasNetworksError):
            project_warehouse.delete("acme")

    def test_delete_succeeds_after_networks_removed(
        self, project_warehouse: JsonProjectWarehouse, network_warehouse: JsonNetworkWarehouse
    ) -> None:
        project_warehouse.create(_project())
        network_warehouse.add(_network(), "v1")
        network_warehouse.delete(_network().network_key)
        project_warehouse.delete("acme")
        assert not project_warehouse.exists("acme")


class TestACascadeStoppedAfterItsFirstNetwork:
    @pytest.fixture()
    def stopped(
        self,
        monkeypatch: pytest.MonkeyPatch,
        project_warehouse: JsonProjectWarehouse,
        network_warehouse: JsonNetworkWarehouse,
    ) -> None:
        project_warehouse.create(_project())
        network_warehouse.add(_network_with_a_long_series(), "v1")
        network_warehouse.add(_network(name="peak"), "v1")
        deleted: list[NetworkKey] = []
        real_delete = JsonNetworkWarehouse.delete

        def stopping_after_the_first(self: JsonNetworkWarehouse, key: NetworkKey) -> None:
            if deleted:
                raise OSError("the process stopped here")
            real_delete(self, key)
            deleted.append(key)

        with pytest.MonkeyPatch.context() as stopping:
            stopping.setattr(JsonNetworkWarehouse, "delete", stopping_after_the_first)
            with pytest.raises(OSError):
                project_warehouse.delete("acme", cascade=True)
        assert len(network_warehouse.list("acme")) == 1

    @pytest.mark.usefixtures("stopped")
    def test_running_it_again_deletes_the_rest_and_the_project(
        self, tmp_path: Path, network_warehouse: JsonNetworkWarehouse
    ) -> None:
        # Arrange
        projects = JsonProjectWarehouse(tmp_path, network_warehouse)

        # Act
        projects.delete("acme", cascade=True)

        # Assert
        assert not projects.exists("acme")
        assert network_warehouse.list() == []
        assert list_network_record_paths(tmp_path, "acme") == []

    @pytest.mark.usefixtures("stopped")
    def test_without_cascade_the_half_emptied_project_is_still_refused(
        self, project_warehouse: JsonProjectWarehouse
    ) -> None:
        # Act / Assert
        with pytest.raises(ProjectHasNetworksError):
            project_warehouse.delete("acme")


class TestProjectExists:
    def test_false_when_absent(self, project_warehouse: JsonProjectWarehouse) -> None:
        assert not project_warehouse.exists("acme")

    def test_true_when_present(self, project_warehouse: JsonProjectWarehouse) -> None:
        project_warehouse.create(_project())
        assert project_warehouse.exists("acme")

    def test_false_for_a_path_traversal_name(self, project_warehouse: JsonProjectWarehouse) -> None:
        # exists() is a query, not a mutation: an unsafe name simply can't exist,
        # rather than raising - unlike get()/create()/... which act on a specific
        # named record and fail loudly on a malformed identifier instead.
        assert not project_warehouse.exists("../../etc/passwd")

    def test_true_for_the_unassigned_project_even_before_any_get_or_create(
        self, project_warehouse: JsonProjectWarehouse
    ) -> None:
        # "" always exists by definition, regardless of whether it has been
        # materialized on disk yet.
        assert project_warehouse.exists("")


class TestALookupOfARecordThatWasNeverStored:
    """A read takes the record lock, and taking it creates the lock file and its parent
    directory. The names come from a URL, so a lookup that wrote one would let a caller
    fill the storage root with lock files for records nobody ever created.
    """

    def test_asking_whether_a_project_exists_writes_nothing(
        self, tmp_path: Path, project_warehouse: JsonProjectWarehouse
    ) -> None:
        for index in range(20):
            assert not project_warehouse.exists(f"unknown_{index}")

        assert not (tmp_path / "projects").exists()

    def test_asking_whether_a_network_exists_writes_nothing(
        self, tmp_path: Path, network_warehouse: JsonNetworkWarehouse
    ) -> None:
        for index in range(20):
            assert not network_warehouse.exists(NetworkKey(project="acme", name=f"n_{index}"))

        assert not (tmp_path / "networks").exists()

    def test_reading_a_project_that_is_not_there_writes_nothing(
        self, tmp_path: Path, project_warehouse: JsonProjectWarehouse
    ) -> None:
        for index in range(20):
            with pytest.raises(ProjectNotFoundError):
                project_warehouse.get(f"unknown_{index}")

        assert not (tmp_path / "projects").exists()

    def test_reading_a_network_that_is_not_there_writes_nothing(
        self, tmp_path: Path, network_warehouse: JsonNetworkWarehouse
    ) -> None:
        for index in range(20):
            with pytest.raises(NetworkNotFoundError):
                network_warehouse.get_version(NetworkKey(project="acme", name=f"n_{index}"))

        assert not (tmp_path / "networks").exists()


class TestProjectListing:
    def test_list_returns_all_known_projects(self, project_warehouse: JsonProjectWarehouse) -> None:
        project_warehouse.create(_project(name="acme"))
        project_warehouse.create(_project(name="beta"))
        assert [record.project.name for record in project_warehouse.list()] == ["", "acme", "beta"]

    def test_list_is_sorted_by_name(self, project_warehouse: JsonProjectWarehouse) -> None:
        project_warehouse.create(_project(name="zeta"))
        project_warehouse.create(_project(name="acme"))
        assert [record.project.name for record in project_warehouse.list()] == ["", "acme", "zeta"]

    def test_list_with_no_projects_yet_answers_the_reserved_project(
        self, project_warehouse: JsonProjectWarehouse
    ) -> None:
        assert [record.project.name for record in project_warehouse.list()] == [""]


class TestAdd:
    def test_returns_first_version(
        self, project_warehouse: JsonProjectWarehouse, network_warehouse: JsonNetworkWarehouse
    ) -> None:
        project_warehouse.create(_project())
        info = network_warehouse.add(_network(), "Initial version")
        assert info.version_number == 1

    def test_title_and_description_are_not_persisted(
        self, project_warehouse: JsonProjectWarehouse, network_warehouse: JsonNetworkWarehouse
    ) -> None:
        # There is no version history for this backend, so a title/description
        # (commit-message-like data) has nowhere meaningful to live.
        project_warehouse.create(_project())
        info = network_warehouse.add(_network(), "Initial version", description="notes")
        assert info.title == ""
        assert info.description == ""

    def test_rejects_unknown_project(
        self, project_warehouse: JsonProjectWarehouse, network_warehouse: JsonNetworkWarehouse
    ) -> None:
        with pytest.raises(ProjectNotFoundError):
            network_warehouse.add(_network(project="nonexistent"), "Initial version")

    def test_succeeds_for_the_default_empty_project(
        self, project_warehouse: JsonProjectWarehouse, network_warehouse: JsonNetworkWarehouse
    ) -> None:
        # NetworkModel.project_name defaults to "" - the reserved, always-
        # existing "unassigned" project, auto-created on demand.
        info = network_warehouse.add(_network(project=""), "v1")
        assert info.version_number == 1

    def test_twice_raises_already_exists(
        self, project_warehouse: JsonProjectWarehouse, network_warehouse: JsonNetworkWarehouse
    ) -> None:
        project_warehouse.create(_project())
        network_warehouse.add(_network(), "Initial version")
        with pytest.raises(NetworkAlreadyExistsError):
            network_warehouse.add(_network(), "Second attempt")

    def test_has_no_parent(
        self, project_warehouse: JsonProjectWarehouse, network_warehouse: JsonNetworkWarehouse
    ) -> None:
        project_warehouse.create(_project())
        info = network_warehouse.add(_network(), "Initial version")
        assert info.parent_version_id is None

    def test_writes_a_json_file_under_the_networks_root(
        self,
        tmp_path: Path,
        project_warehouse: JsonProjectWarehouse,
        network_warehouse: JsonNetworkWarehouse,
    ) -> None:
        project_warehouse.create(_project())
        network_warehouse.add(_network(), "v1")
        files = [
            path
            for path in list_network_record_paths(tmp_path)
            if path.parent.name.startswith("baseline-")
        ]
        assert len(files) == 1


class TestProjectListNetworkRecords:
    def test_lists_networks_by_project_name(
        self, project_warehouse: JsonProjectWarehouse, network_warehouse: JsonNetworkWarehouse
    ) -> None:
        project_warehouse.create(_project(name="acme"))
        network_warehouse.add(_network(project="acme", name="a"), "v1")
        assert [record.key for record in project_warehouse.list_network_records("acme")] == [
            NetworkKey(project="acme", name="a")
        ]

    def test_lists_networks_by_project_model(
        self, project_warehouse: JsonProjectWarehouse, network_warehouse: JsonNetworkWarehouse
    ) -> None:
        project = _project(name="acme")
        project_warehouse.create(project)
        network_warehouse.add(_network(project="acme", name="a"), "v1")
        assert [record.key for record in project_warehouse.list_network_records(project)] == [
            NetworkKey(project="acme", name="a")
        ]

    def test_unknown_project_raises(self, project_warehouse: JsonProjectWarehouse) -> None:
        with pytest.raises(ProjectNotFoundError):
            project_warehouse.list_network_records("ghost")

    def test_rejects_invalid_project_type(self, project_warehouse: JsonProjectWarehouse) -> None:
        with pytest.raises(TypeError):
            project_warehouse.list_network_records(123)  # type: ignore[arg-type]

    def test_lists_networks_under_the_unassigned_project(
        self, project_warehouse: JsonProjectWarehouse, network_warehouse: JsonNetworkWarehouse
    ) -> None:
        network_warehouse.add(_network(project="", name="a"), "v1")
        assert [record.key for record in project_warehouse.list_network_records("")] == [
            NetworkKey(project="", name="a")
        ]


class TestUpdate:
    def test_update_overwrites_the_stored_network(
        self, network_warehouse: JsonNetworkWarehouse, project_warehouse: JsonProjectWarehouse
    ) -> None:
        project_warehouse.create(_project())
        network_warehouse.add(_network(), "Initial version")
        updated = _network()
        bus = ComponentModel(name="bus_1", component_type="Bus")
        updated.set_components([bus])
        info = network_warehouse.update(updated.network_key, updated, "Adds a solar plant")
        assert info.version_number == 1
        assert info.title == ""
        assert network_warehouse.get_version(_network().network_key).network.components == (bus,)

    def test_update_unknown_network_raises(self, network_warehouse: JsonNetworkWarehouse) -> None:
        with pytest.raises(NetworkNotFoundError):
            network_warehouse.update(KEY, _network(), "No such record")

    def test_update_result_has_no_parent(
        self, network_warehouse: JsonNetworkWarehouse, project_warehouse: JsonProjectWarehouse
    ) -> None:
        project_warehouse.create(_project())
        network_warehouse.add(_network(), "v1")
        second = network_warehouse.update(KEY, _network(), "v2")
        assert second.parent_version_id is None

    def test_update_ignores_the_given_parent_version_id_when_it_is_current(
        self, network_warehouse: JsonNetworkWarehouse, project_warehouse: JsonProjectWarehouse
    ) -> None:
        project_warehouse.create(_project())
        first = network_warehouse.add(_network(), "v1")
        second = network_warehouse.update(KEY, _network(), "v2", parent_version_id=first.version_id)
        assert second.parent_version_id is None

    def test_update_succeeds_despite_a_stale_non_current_parent(
        self, network_warehouse: JsonNetworkWarehouse, project_warehouse: JsonProjectWarehouse
    ) -> None:
        # There is no optimistic-concurrency check for this backend: a write is
        # last-write-wins regardless of what parent_version_id names.
        project_warehouse.create(_project())
        first = network_warehouse.add(_network(), "v1")
        network_warehouse.update(KEY, _network(), "v2")
        third = network_warehouse.update(KEY, _network(), "v3", parent_version_id=first.version_id)
        assert third.version_number == 1

    def test_update_succeeds_with_an_unknown_parent_version_id(
        self, network_warehouse: JsonNetworkWarehouse, project_warehouse: JsonProjectWarehouse
    ) -> None:
        project_warehouse.create(_project())
        network_warehouse.add(_network(), "v1")
        second = network_warehouse.update(
            KEY, _network(), "v2", parent_version_id=VersionId("nope")
        )
        assert second.version_number == 1


class TestGetVersion:
    def test_reports_the_current_version_by_default(
        self, network_warehouse: JsonNetworkWarehouse, project_warehouse: JsonProjectWarehouse
    ) -> None:
        project_warehouse.create(_project())
        network_warehouse.add(_network(), "v1")
        updated = _network()
        updated.set_components([ComponentModel(name="bus_1", component_type="Bus")])
        second = network_warehouse.update(updated.network_key, updated, "v2")
        stored = network_warehouse.get_version(_network().network_key)
        assert (stored.network, stored.version) == (updated, second)

    def test_reports_the_version_a_named_id_names(
        self, network_warehouse: JsonNetworkWarehouse, project_warehouse: JsonProjectWarehouse
    ) -> None:
        project_warehouse.create(_project())
        first = network_warehouse.add(_network(), "v1")
        stored = network_warehouse.get_version(_network().network_key, version_id=first.version_id)
        assert (stored.network, stored.version) == (_network(), first)

    def test_a_superseded_version_id_raises(
        self, network_warehouse: JsonNetworkWarehouse, project_warehouse: JsonProjectWarehouse
    ) -> None:
        project_warehouse.create(_project())
        first = network_warehouse.add(_network(), "v1")
        network_warehouse.update(KEY, _network(), "v2")
        with pytest.raises(VersionNotFoundError):
            network_warehouse.get_version(_network().network_key, version_id=first.version_id)

    def test_unknown_network_raises(self, network_warehouse: JsonNetworkWarehouse) -> None:
        with pytest.raises(NetworkNotFoundError):
            network_warehouse.get_version(NetworkKey(project="acme", name="missing"))

    def test_unknown_version_raises(
        self, network_warehouse: JsonNetworkWarehouse, project_warehouse: JsonProjectWarehouse
    ) -> None:
        project_warehouse.create(_project())
        network_warehouse.add(_network(), "v1")
        with pytest.raises(VersionNotFoundError):
            network_warehouse.get_version(_network().network_key, version_id=VersionId("nope"))


_EARLIER_RECORD_KEYS = ("created_at", "network", "series")


class TestARecordWrittenWithNoVersionToken:
    @pytest.fixture()
    def earlier_record(
        self,
        tmp_path: Path,
        project_warehouse: JsonProjectWarehouse,
        network_warehouse: JsonNetworkWarehouse,
    ) -> Path:
        path = _stored_file(tmp_path, project_warehouse, network_warehouse)
        stored = json.loads(path.read_text(encoding="utf-8"))
        path.write_text(json.dumps({key: stored[key] for key in _EARLIER_RECORD_KEYS}))
        return path

    def test_its_version_id_is_its_mtime(
        self, earlier_record: Path, network_warehouse: JsonNetworkWarehouse
    ) -> None:
        # Act
        found = network_warehouse.get_record(KEY).version.version_id

        # Assert
        assert found == VersionId(str(earlier_record.stat().st_mtime_ns))

    def test_its_next_write_gives_it_a_version_id_its_mtime_does_not_move(
        self, earlier_record: Path, network_warehouse: JsonNetworkWarehouse
    ) -> None:
        # Arrange
        read = network_warehouse.get_record(KEY).version.version_id

        # Act
        written = network_warehouse.update(KEY, _network(), "v2", expected_version_id=read)
        os.utime(earlier_record, ns=(0, 0))

        # Assert
        assert network_warehouse.get_record(KEY).version.version_id == written.version_id
        assert written.version_id != read


class TestDiff:
    def test_no_differences(
        self, network_warehouse: JsonNetworkWarehouse, project_warehouse: JsonProjectWarehouse
    ) -> None:
        project_warehouse.create(_project())
        network_warehouse.add(_network(), "v1")
        result = network_warehouse.build_diff(_network())
        assert result.framework_name_changed is False
        assert result.timesteps_changed is False
        assert result.added_components == ()
        assert result.removed_components == ()
        assert result.changed_components == ()

    def test_added_component(
        self, network_warehouse: JsonNetworkWarehouse, project_warehouse: JsonProjectWarehouse
    ) -> None:
        project_warehouse.create(_project())
        network_warehouse.add(_network(), "v1")
        incoming = _network()
        bus = ComponentModel(name="bus_1", component_type="Bus")
        incoming.set_components([bus])
        result = network_warehouse.build_diff(incoming)
        assert result.added_components == (bus,)

    def test_diff_against_a_superseded_version_raises(
        self, network_warehouse: JsonNetworkWarehouse, project_warehouse: JsonProjectWarehouse
    ) -> None:
        project_warehouse.create(_project())
        first = network_warehouse.add(_network(), "v1")
        network_warehouse.update(KEY, _network(), "v2")
        with pytest.raises(VersionNotFoundError):
            network_warehouse.build_diff(_network(), version_id=first.version_id)

    def test_diff_unknown_network_raises(self, network_warehouse: JsonNetworkWarehouse) -> None:
        with pytest.raises(NetworkNotFoundError):
            network_warehouse.build_diff(_network())


class TestDelete:
    def test_delete_removes_the_record(
        self, network_warehouse: JsonNetworkWarehouse, project_warehouse: JsonProjectWarehouse
    ) -> None:
        project_warehouse.create(_project())
        network_warehouse.add(_network(), "v1")
        network_warehouse.delete(_network().network_key)
        assert not network_warehouse.exists(_network().network_key)

    def test_delete_unknown_network_raises(self, network_warehouse: JsonNetworkWarehouse) -> None:
        with pytest.raises(NetworkNotFoundError):
            network_warehouse.delete(_network().network_key)


class TestDeleteVersion:
    def test_deleting_the_current_version_raises_last_version_error(
        self, network_warehouse: JsonNetworkWarehouse, project_warehouse: JsonProjectWarehouse
    ) -> None:
        # There is always at most one version stored, so it is always "the
        # last one" - delete() removes the whole network instead.
        project_warehouse.create(_project())
        first = network_warehouse.add(_network(), "v1")
        with pytest.raises(LastVersionError):
            network_warehouse.delete_version(_network().network_key, first.version_id)

    def test_deleting_a_superseded_version_raises_unknown_version(
        self, network_warehouse: JsonNetworkWarehouse, project_warehouse: JsonProjectWarehouse
    ) -> None:
        project_warehouse.create(_project())
        first = network_warehouse.add(_network(), "v1")
        network_warehouse.update(KEY, _network(), "v2")
        with pytest.raises(VersionNotFoundError):
            network_warehouse.delete_version(_network().network_key, first.version_id)

    def test_unknown_network_raises(self, network_warehouse: JsonNetworkWarehouse) -> None:
        with pytest.raises(NetworkNotFoundError):
            network_warehouse.delete_version(_network().network_key, VersionId("v1"))


class TestExists:
    def test_false_when_absent(self, network_warehouse: JsonNetworkWarehouse) -> None:
        assert not network_warehouse.exists(_network().network_key)

    def test_true_when_present(
        self, network_warehouse: JsonNetworkWarehouse, project_warehouse: JsonProjectWarehouse
    ) -> None:
        project_warehouse.create(_project())
        network_warehouse.add(_network(), "v1")
        assert network_warehouse.exists(_network().network_key)

    def test_false_for_a_path_traversal_key(self, network_warehouse: JsonNetworkWarehouse) -> None:
        assert not network_warehouse.exists(NetworkKey(project="..", name="baseline"))

    def test_true_for_a_network_under_the_unassigned_project(
        self, project_warehouse: JsonProjectWarehouse, network_warehouse: JsonNetworkWarehouse
    ) -> None:
        network_warehouse.add(_network(project="", name="baseline"), "v1")
        assert network_warehouse.exists(NetworkKey(project="", name="baseline"))


class TestListVersions:
    def test_returns_a_single_entry_for_the_current_version(
        self, network_warehouse: JsonNetworkWarehouse, project_warehouse: JsonProjectWarehouse
    ) -> None:
        project_warehouse.create(_project())
        network_warehouse.add(_network(), "v1")
        network_warehouse.update(KEY, _network(), "v2")
        network_warehouse.update(KEY, _network(), "v3")
        versions = network_warehouse.list_versions(_network().network_key)
        assert [v.title for v in versions] == [""]
        assert [v.version_number for v in versions] == [1]

    def test_unknown_network_raises(self, network_warehouse: JsonNetworkWarehouse) -> None:
        with pytest.raises(NetworkNotFoundError):
            network_warehouse.list_versions(_network().network_key)


class TestRecords:
    """This adapter keeps one version, so creation time has to be stored: reading it
    back off the current version would report the last save."""

    def test_get_record_reports_the_current_version(
        self, network_warehouse: JsonNetworkWarehouse, project_warehouse: JsonProjectWarehouse
    ) -> None:
        project_warehouse.create(_project())
        network_warehouse.add(_network(), "v1")
        v2 = network_warehouse.update(KEY, _network(), "v2")
        record = network_warehouse.get_record(_network().network_key)
        assert record.key == _network().network_key
        assert record.framework_name == "pypsa"
        assert record.version.version_id == v2.version_id

    def test_an_update_does_not_move_the_creation_time(
        self, network_warehouse: JsonNetworkWarehouse, project_warehouse: JsonProjectWarehouse
    ) -> None:
        # The version's own created_at no longer exists as a separate stamp: with
        # no version block stored, it is the same carried-forward record timestamp.
        project_warehouse.create(_project())
        v1 = network_warehouse.add(_network(), "v1")
        network_warehouse.update(KEY, _network(), "v2")
        record = network_warehouse.get_record(_network().network_key)
        assert record.created_at == v1.created_at
        assert record.version.created_at == v1.created_at

    def test_get_record_unknown_network_raises(
        self, network_warehouse: JsonNetworkWarehouse
    ) -> None:
        with pytest.raises(NetworkNotFoundError):
            network_warehouse.get_record(_network().network_key)

    def test_list_records_covers_the_same_networks_as_list(
        self, network_warehouse: JsonNetworkWarehouse, project_warehouse: JsonProjectWarehouse
    ) -> None:
        project_warehouse.create(_project(name="acme"))
        project_warehouse.create(_project(name="beta"))
        network_warehouse.add(_network(project="acme", name="a"), "v1")
        network_warehouse.add(_network(project="beta", name="c"), "v1")
        assert [r.key for r in network_warehouse.list_records()] == network_warehouse.list()
        assert [r.key for r in network_warehouse.list_records("acme")] == network_warehouse.list(
            "acme"
        )


class TestListing:
    def test_list_scoped_to_project(
        self, network_warehouse: JsonNetworkWarehouse, project_warehouse: JsonProjectWarehouse
    ) -> None:
        project_warehouse.create(_project(name="acme"))
        project_warehouse.create(_project(name="beta"))
        network_warehouse.add(_network(project="acme", name="a"), "v1")
        network_warehouse.add(_network(project="acme", name="b"), "v1")
        network_warehouse.add(_network(project="beta", name="c"), "v1")
        assert set(network_warehouse.list("acme")) == {
            NetworkKey(project="acme", name="a"),
            NetworkKey(project="acme", name="b"),
        }

    def test_list_scoped_to_project_model(
        self, network_warehouse: JsonNetworkWarehouse, project_warehouse: JsonProjectWarehouse
    ) -> None:
        project_warehouse.create(_project(name="acme"))
        network_warehouse.add(_network(project="acme", name="a"), "v1")
        assert set(network_warehouse.list(_project(name="acme"))) == {
            NetworkKey(project="acme", name="a"),
        }

    def test_list_with_no_filter_returns_every_project(
        self, network_warehouse: JsonNetworkWarehouse, project_warehouse: JsonProjectWarehouse
    ) -> None:
        project_warehouse.create(_project(name="acme"))
        project_warehouse.create(_project(name="beta"))
        network_warehouse.add(_network(project="acme", name="a"), "v1")
        network_warehouse.add(_network(project="beta", name="c"), "v1")
        assert set(network_warehouse.list()) == {
            NetworkKey(project="acme", name="a"),
            NetworkKey(project="beta", name="c"),
        }

    def test_list_with_no_networks_yet_returns_empty(
        self, network_warehouse: JsonNetworkWarehouse
    ) -> None:
        assert network_warehouse.list() == []

    def test_list_scoped_to_a_project_with_no_networks_returns_empty(
        self, network_warehouse: JsonNetworkWarehouse, project_warehouse: JsonProjectWarehouse
    ) -> None:
        project_warehouse.create(_project(name="empty"))
        assert network_warehouse.list("empty") == []

    def test_list_rejects_invalid_project_type(
        self, network_warehouse: JsonNetworkWarehouse
    ) -> None:
        with pytest.raises(TypeError):
            network_warehouse.list(project=123)  # type: ignore[arg-type]

    def test_list_scoped_to_a_path_traversal_name_returns_empty(
        self, network_warehouse: JsonNetworkWarehouse
    ) -> None:
        assert network_warehouse.list("../../etc") == []

    def test_list_scoped_to_the_unassigned_project(
        self, network_warehouse: JsonNetworkWarehouse, project_warehouse: JsonProjectWarehouse
    ) -> None:
        network_warehouse.add(_network(project="", name="a"), "v1")
        assert network_warehouse.list("") == [NetworkKey(project="", name="a")]

    def test_unfiltered_list_reports_the_unassigned_project_as_empty_string(
        self, network_warehouse: JsonNetworkWarehouse, project_warehouse: JsonProjectWarehouse
    ) -> None:
        # The on-disk segment for "" is an internal implementation detail
        # (see _paths.encode_project_segment) - it must never leak into a returned
        # NetworkKey.
        network_warehouse.add(_network(project="", name="a"), "v1")
        assert network_warehouse.list() == [NetworkKey(project="", name="a")]


def _stored_file(
    tmp_path: Path,
    project_warehouse: JsonProjectWarehouse,
    network_warehouse: JsonNetworkWarehouse,
) -> Path:
    project_warehouse.create(_project())
    network_warehouse.add(_network(), "v1")
    return build_network_record_path(tmp_path, "acme", "baseline")


def _rewrite(path: Path, **fields: object) -> None:
    stored = json.loads(path.read_text(encoding="utf-8"))
    path.write_text(json.dumps({**stored, **fields}), encoding="utf-8")


class TestCorruptRecord:
    def test_list_raises_on_a_malformed_network_file(
        self,
        tmp_path: Path,
        project_warehouse: JsonProjectWarehouse,
        network_warehouse: JsonNetworkWarehouse,
    ) -> None:
        project_warehouse.create(_project())
        broken = build_network_record_path(tmp_path, "acme", "broken")
        broken.parent.mkdir(parents=True)
        broken.write_text("{not valid json", encoding="utf-8")
        with pytest.raises(CorruptRecordError):
            network_warehouse.list("acme")

    def test_list_raises_on_a_network_file_missing_expected_keys(
        self,
        tmp_path: Path,
        project_warehouse: JsonProjectWarehouse,
        network_warehouse: JsonNetworkWarehouse,
    ) -> None:
        project_warehouse.create(_project())
        broken = build_network_record_path(tmp_path, "acme", "broken")
        broken.parent.mkdir(parents=True)
        broken.write_text('{"network": {}}', encoding="utf-8")
        with pytest.raises(CorruptRecordError):
            network_warehouse.list("acme")

    def test_get_raises_on_a_network_file_missing_expected_keys(
        self,
        tmp_path: Path,
        project_warehouse: JsonProjectWarehouse,
        network_warehouse: JsonNetworkWarehouse,
    ) -> None:
        project_warehouse.create(_project())
        network_warehouse.add(_network(), "v1")
        path = build_network_record_path(tmp_path, "acme", "baseline")
        path.write_text("{}", encoding="utf-8")
        with pytest.raises(CorruptRecordError):
            network_warehouse.get_version(_network().network_key)

    def test_get_raises_when_a_long_series_lost_its_partitions(
        self,
        tmp_path: Path,
        project_warehouse: JsonProjectWarehouse,
        network_warehouse: JsonNetworkWarehouse,
    ) -> None:
        """What a save that wrote the document and then died would leave. Reading the
        series as empty instead would lose every number without saying so."""
        project_warehouse.create(_project())
        network_warehouse.add(_network_with_a_long_series(), "v1")
        discard_series_except(build_network_record_path(tmp_path, "acme", "baseline"), keep=None)

        with pytest.raises(CorruptRecordError):
            network_warehouse.get_version(_network().network_key)

    def test_get_raises_on_a_creation_time_that_is_not_a_timestamp(
        self,
        tmp_path: Path,
        project_warehouse: JsonProjectWarehouse,
        network_warehouse: JsonNetworkWarehouse,
    ) -> None:
        path = _stored_file(tmp_path, project_warehouse, network_warehouse)
        _rewrite(path, created_at="the day before yesterday")
        with pytest.raises(CorruptRecordError):
            network_warehouse.get_version(_network().network_key)

    def test_get_raises_when_created_at_is_missing(
        self,
        tmp_path: Path,
        project_warehouse: JsonProjectWarehouse,
        network_warehouse: JsonNetworkWarehouse,
    ) -> None:
        # created_at is required now: there is no version block left to fall
        # back to for a record written before creation time was tracked.
        path = _stored_file(tmp_path, project_warehouse, network_warehouse)
        stored = json.loads(path.read_text(encoding="utf-8"))
        del stored["created_at"]
        path.write_text(json.dumps(stored), encoding="utf-8")
        with pytest.raises(CorruptRecordError):
            network_warehouse.get_version(_network().network_key)

    def test_a_null_framework_name_is_corrupt_to_every_read_of_the_record(
        self,
        tmp_path: Path,
        project_warehouse: JsonProjectWarehouse,
        network_warehouse: JsonNetworkWarehouse,
    ) -> None:
        path = _stored_file(tmp_path, project_warehouse, network_warehouse)
        stored = json.loads(path.read_text(encoding="utf-8"))
        stored["network"]["framework_name"] = None
        path.write_text(json.dumps(stored), encoding="utf-8")

        with pytest.raises(CorruptRecordError):
            network_warehouse.get_record(_network().network_key)
        with pytest.raises(CorruptRecordError):
            network_warehouse.list_records("acme")

    def test_get_raises_corrupt_record_on_a_body_the_model_refuses(
        self,
        tmp_path: Path,
        project_warehouse: JsonProjectWarehouse,
        network_warehouse: JsonNetworkWarehouse,
    ) -> None:
        path = _stored_file(tmp_path, project_warehouse, network_warehouse)
        _rewrite(path, network={"name": "baseline", "timesteps": "not a list"})
        with pytest.raises(CorruptRecordError):
            network_warehouse.get_version(_network().network_key)


class TestACorruptProjectRecord:
    """The git project adapter answers `CorruptRecordError` for a project file it
    cannot read (`_git._migrate_project_file`), so this adapter has to as well: a
    record kind's two backends must not disagree about what an unreadable file raises.
    """

    def test_get_raises_on_a_file_it_cannot_open(
        self, tmp_path: Path, project_warehouse: JsonProjectWarehouse
    ) -> None:
        # Arrange
        path = build_project_record_path(tmp_path, "acme")
        path.parent.mkdir(parents=True, exist_ok=True)
        path.mkdir()

        # Act / Assert
        with pytest.raises(CorruptRecordError):
            project_warehouse.get("acme")

    def test_get_raises_on_a_file_that_is_not_utf8(
        self, tmp_path: Path, project_warehouse: JsonProjectWarehouse
    ) -> None:
        project_warehouse.create(_project())
        build_project_record_path(tmp_path, "acme").write_bytes(b'{"name": "\xff\xfe"}')

        with pytest.raises(CorruptRecordError):
            project_warehouse.get("acme")

    def test_get_raises_on_a_malformed_file(
        self, tmp_path: Path, project_warehouse: JsonProjectWarehouse
    ) -> None:
        project_warehouse.create(_project())
        build_project_record_path(tmp_path, "acme").write_text("{not valid json", encoding="utf-8")

        with pytest.raises(CorruptRecordError):
            project_warehouse.get("acme")

    def test_get_raises_on_a_body_the_model_refuses(
        self, tmp_path: Path, project_warehouse: JsonProjectWarehouse
    ) -> None:
        project_warehouse.create(_project())
        build_project_record_path(tmp_path, "acme").write_text(
            json.dumps({"description": "no name at all"}), encoding="utf-8"
        )

        with pytest.raises(CorruptRecordError):
            project_warehouse.get("acme")

    def test_list_raises_rather_than_passing_over_the_record(
        self, tmp_path: Path, project_warehouse: JsonProjectWarehouse
    ) -> None:
        """Matching the network listing, which fails on one unreadable record rather
        than reporting the rest as the whole answer."""
        project_warehouse.create(_project())
        build_project_record_path(tmp_path, "acme").write_text("{not valid json", encoding="utf-8")

        with pytest.raises(CorruptRecordError):
            project_warehouse.list()


class TestPersistsAcrossInstances:
    """The whole point of a JSON-file adapter: a fresh instance pointed at
    the same root sees what a prior instance wrote."""

    def test_project_and_network_survive_a_new_warehouse_instance(self, tmp_path: Path) -> None:
        first_networks = JsonNetworkWarehouse(tmp_path)
        first_projects = JsonProjectWarehouse(tmp_path, first_networks)
        first_projects.create(_project(description="Acme's networks"))
        bus = ComponentModel(name="bus_1", component_type="Bus", v_nom=110.0)  # type: ignore[call-arg]
        network = _network()
        network.set_components([bus])
        first_networks.add(network, "Initial version")

        second_networks = JsonNetworkWarehouse(tmp_path)
        second_projects = JsonProjectWarehouse(tmp_path, second_networks)
        assert second_projects.get("acme").project.description == "Acme's networks"
        assert second_networks.get_version(network.network_key).network == network


class TestReferentialIntegrity:
    def test_network_create_requires_existing_project(
        self, project_warehouse: JsonProjectWarehouse, network_warehouse: JsonNetworkWarehouse
    ) -> None:
        with pytest.raises(ProjectNotFoundError):
            network_warehouse.add(_network(project="ghost"), "v1")

    def test_network_create_succeeds_once_project_exists(
        self, network_warehouse: JsonNetworkWarehouse, project_warehouse: JsonProjectWarehouse
    ) -> None:
        project_warehouse.create(_project())
        network_warehouse.add(_network(), "v1")
        assert network_warehouse.exists(_network().network_key)

    def test_project_list_includes_projects_with_no_networks(
        self, network_warehouse: JsonNetworkWarehouse, project_warehouse: JsonProjectWarehouse
    ) -> None:
        project_warehouse.create(_project(name="empty"))
        assert network_warehouse.list("empty") == []
        assert [record.project.name for record in project_warehouse.list()] == ["", "empty"]


class TestAddAuthoredVersionReplacesTheOneVersion:
    """This adapter keeps one version and no genealogy, so results replace it and
    nothing records which run wrote them.

    The parent a run's version is built from is therefore the stored document itself,
    because no older version survives to read. An edit made while the solve ran keeps
    its components, and the results are written onto them. The git adapter reads the
    version the run actually named, so only it can pair results with the inputs they
    answer for.
    """

    def test_the_results_become_the_stored_version(
        self,
        network_warehouse: JsonNetworkWarehouse,
        project_warehouse: JsonProjectWarehouse,
        build_solved_handover: Callable[..., Any],
    ) -> None:
        project_warehouse.create(_project())
        first = network_warehouse.add(_network(), "create network")

        results = network_warehouse.update(
            KEY,
            SolveResult(RunAttempt(run_id="R1", attempt_id="J1"), build_solved_handover().handover),
            "results of R1",
            parent_version_id=first.version_id,
        )

        current = network_warehouse.get_record(_network().network_key).version
        assert current.version_id == results.version_id
        assert current.authoring_run_id is None

    def test_results_are_written_onto_an_edit_made_while_the_solve_ran(
        self,
        network_warehouse: JsonNetworkWarehouse,
        project_warehouse: JsonProjectWarehouse,
        build_solved_handover: Callable[..., Any],
    ) -> None:
        project_warehouse.create(_project())
        solved_input = network_warehouse.add(_network(), "create network")
        edited = _network()
        edited.set_components([ComponentModel(name="bus_1", component_type="Bus")])
        network_warehouse.update(edited.network_key, edited, "add a bus")

        network_warehouse.update(
            KEY,
            SolveResult(RunAttempt(run_id="R1", attempt_id="J1"), build_solved_handover().handover),
            "results of R1",
            parent_version_id=solved_input.version_id,
        )

        stored = network_warehouse.get_version(_network().network_key).network
        assert [component.name for component in stored.components] == ["bus_1"]


def test_a_lowered_limit_sends_a_short_series_to_parquet(tmp_path: Path) -> None:
    networks = JsonNetworkWarehouse(tmp_path, max_inline_length=2)
    projects = JsonProjectWarehouse(tmp_path, networks)
    projects.create(_project())
    network = _network()
    network.timesteps = ("t1", "t2", "t3")
    generator = ComponentModel(name="gas", component_type="Generator")
    network.add_or_replace(generator)
    generator.set_parameter(
        Parameter(attribute="p", values=(1.0, 2.0, 3.0)), check_capability=False
    )
    networks.add(network, "create network")

    assert list(tmp_path.rglob("*.parquet"))
    held = networks.get_version(network.network_key).network.find_component(
        ComponentKey(name="gas", component_type="Generator")
    )
    assert held is not None
    assert {p.attribute: tuple(p.values.tolist()) for p in held.parameters}["p"] == (1.0, 2.0, 3.0)


class TestTheDocumentPublishesThePartitions:
    """A save writes fresh partitions and then the document naming them, so the
    document write is the only step that can publish new numbers."""

    def _series_of(self, network_warehouse: JsonNetworkWarehouse) -> tuple[float, ...]:
        held = network_warehouse.get_version(_network().network_key).network.find_component(
            ComponentKey(name="gas", component_type="Generator")
        )
        assert held is not None
        return {
            parameter.attribute: tuple(parameter.values.tolist()) for parameter in held.parameters
        }["p"]

    def test_a_save_leaves_one_partition_directory(
        self,
        tmp_path: Path,
        project_warehouse: JsonProjectWarehouse,
        network_warehouse: JsonNetworkWarehouse,
    ) -> None:
        project_warehouse.create(_project())
        network_warehouse.add(_network_with_a_long_series(), "v1")

        network_warehouse.update(KEY, _network_with_a_long_series(_long_values(1.0)), "v2")

        assert (
            len(list_series_directories(build_network_record_path(tmp_path, "acme", "baseline")))
            == 1
        )

    def test_a_document_that_fails_to_write_leaves_the_previous_numbers(
        self,
        project_warehouse: JsonProjectWarehouse,
        network_warehouse: JsonNetworkWarehouse,
    ) -> None:
        """The previous document still names the previous partitions and nothing has
        removed those, so the version reads back exactly as it did before."""
        project_warehouse.create(_project())
        network_warehouse.add(_network_with_a_long_series(), "v1")

        def _refuse(*args: object, **kwargs: object) -> None:
            raise OSError("the disk filled up")

        # Its own context, so undoing it leaves the cleared framework registry alone.
        with pytest.MonkeyPatch.context() as refusing:
            refusing.setattr(json_network_warehouse, "write_atomically", _refuse)
            with pytest.raises(OSError):
                network_warehouse.update(
                    KEY, _network_with_a_long_series(_long_values(1000.0)), "v2"
                )

        assert self._series_of(network_warehouse) == _long_values()


def test_a_record_whose_network_block_lacks_an_identity_reports_corruption(tmp_path: Path) -> None:
    """`list` and `list_records` must agree on the same file: both read the record's
    identity off the raw document, and a record missing it is corrupt to either."""
    warehouse = JsonNetworkWarehouse(tmp_path)
    record = build_network_record_path(tmp_path, "acme", "baseline")
    record.parent.mkdir(parents=True)
    record.write_text(
        json.dumps({"created_at": "2025-01-01T00:00:00", "network": {"name": "baseline"}}),
        encoding="utf-8",
    )

    with pytest.raises(CorruptRecordError):
        warehouse.list_records("acme")
    with pytest.raises(CorruptRecordError):
        warehouse.list("acme")


class TestAReadAnswersTheKeyItWasAskedFor:
    def test_get_version(
        self,
        tmp_path: Path,
        project_warehouse: JsonProjectWarehouse,
        network_warehouse: JsonNetworkWarehouse,
    ) -> None:
        # Arrange
        path = _stored_file(tmp_path, project_warehouse, network_warehouse)
        stored = json.loads(path.read_text(encoding="utf-8"))
        _rewrite(path, network={**stored["network"], "project_name": "elsewhere"})

        # Act
        found = network_warehouse.get_version(KEY)

        # Assert
        assert found.network.network_key == KEY

    def test_get_record(
        self,
        tmp_path: Path,
        project_warehouse: JsonProjectWarehouse,
        network_warehouse: JsonNetworkWarehouse,
    ) -> None:
        # Arrange
        path = _stored_file(tmp_path, project_warehouse, network_warehouse)
        stored = json.loads(path.read_text(encoding="utf-8"))
        _rewrite(path, network={**stored["network"], "project_name": "elsewhere"})

        # Act
        found = network_warehouse.get_record(KEY)

        # Assert
        assert found.key == KEY


RENAMED = NetworkKey(project="zenith", name="baseline")
LONG_AGO = datetime(2000, 1, 1, tzinfo=UTC)


def _refuse(*args: object, **kwargs: object) -> None:
    raise OSError("the process stopped here")


_unlink = Path.unlink


def _refuse_the_project_record(path: Path, missing_ok: bool = False) -> None:
    if path.name == "project.json":
        _refuse()
    _unlink(path, missing_ok=missing_ok)


_WHERE_A_RENAME_CAN_STOP: dict[str, tuple[object, str, Callable[..., None]]] = {
    "after its intent": (_json_rename, "move_network", _refuse),
    "before a network's mtime is put back": (os, "utime", _refuse),
    "before the old document is removed": (Path, "unlink", _refuse),
    "after its networks": (JsonProjectWarehouse, "_move_project_record", _refuse),
    "before the old project record is removed": (Path, "unlink", _refuse_the_project_record),
    "after the project": (_json_rename, "add_alias", _refuse),
}


class TestAnInterruptedRename:
    @pytest.fixture(params=list(_WHERE_A_RENAME_CAN_STOP))
    def interrupted(
        self,
        request: pytest.FixtureRequest,
        tmp_path: Path,
        project_warehouse: JsonProjectWarehouse,
        network_warehouse: JsonNetworkWarehouse,
    ) -> VersionId:
        """The network's version id before the rename."""
        project_warehouse.create(_project(description="2030 pathways"))
        version_id = network_warehouse.add(_network_with_a_long_series(), "v1").version_id
        owner, name, stop = _WHERE_A_RENAME_CAN_STOP[str(request.param)]
        with pytest.MonkeyPatch.context() as stopping:
            stopping.setattr(owner, name, stop)
            with pytest.raises(OSError):
                project_warehouse.rename("acme", "zenith")
        return version_id

    def _reopen(self, root: Path) -> tuple[JsonProjectWarehouse, JsonNetworkWarehouse]:
        networks = JsonNetworkWarehouse(root)
        return JsonProjectWarehouse(root, networks), networks

    def test_the_project_goes_by_its_new_name(self, tmp_path: Path, interrupted: VersionId) -> None:
        # Act
        projects, _ = self._reopen(tmp_path)

        # Assert
        assert projects.get("zenith").project == _project("zenith", "2030 pathways")
        assert not projects.exists("acme")

    def test_the_network_keeps_its_numbers_and_its_version_id(
        self, tmp_path: Path, interrupted: VersionId
    ) -> None:
        # Act
        _, networks = self._reopen(tmp_path)

        # Assert
        found = networks.get_version(RENAMED, version_id=interrupted)
        held = found.network.find_component(ComponentKey(name="gas", component_type="Generator"))
        assert held is not None
        assert {
            parameter.attribute: tuple(parameter.values.tolist()) for parameter in held.parameters
        }["p"] == _long_values()
        assert networks.list() == [RENAMED]

    def test_the_alias_is_recorded(self, tmp_path: Path, interrupted: VersionId) -> None:
        # Act
        projects, _ = self._reopen(tmp_path)

        # Assert
        assert projects.find_renamed_project("acme", as_of=LONG_AGO) == "zenith"

    def test_a_later_construction_leaves_a_new_project_under_the_old_name(
        self, tmp_path: Path, interrupted: VersionId
    ) -> None:
        # Arrange
        finished, networks = self._reopen(tmp_path)
        finished.create(_project("acme", "a new acme"))
        networks.add(_network(), "v1")

        # Act
        projects, networks = self._reopen(tmp_path)

        # Assert
        assert projects.get("acme").project.description == "a new acme"
        assert networks.list() == [KEY, RENAMED]


class TestACascadeMeetingARenameStoppedAfterItLooked:
    """Another process stops a rename of the project after the cascade has finished the
    pending renames, and before it takes the project lock."""

    @pytest.fixture(params=list(_WHERE_A_RENAME_CAN_STOP))
    def cascading(
        self,
        request: pytest.FixtureRequest,
        monkeypatch: pytest.MonkeyPatch,
        tmp_path: Path,
        project_warehouse: JsonProjectWarehouse,
        network_warehouse: JsonNetworkWarehouse,
    ) -> None:
        project_warehouse.create(_project(description="2030 pathways"))
        network_warehouse.add(_network_with_a_long_series(), "v1")
        other_process = JsonProjectWarehouse(tmp_path, JsonNetworkWarehouse(tmp_path))
        real_finish = JsonProjectWarehouse._finish_every_pending_rename
        stopped: list[str] = []

        def finishing_then_a_rename_stops(self: JsonProjectWarehouse, *names: str) -> None:
            real_finish(self, *names)
            if not stopped:
                stopped.append(str(request.param))
                owner, name, stop = _WHERE_A_RENAME_CAN_STOP[str(request.param)]
                with pytest.MonkeyPatch.context() as stopping:
                    stopping.setattr(owner, name, stop)
                    with pytest.raises(OSError):
                        other_process.rename("acme", "zenith")

        monkeypatch.setattr(
            JsonProjectWarehouse, "_finish_every_pending_rename", finishing_then_a_rename_stops
        )

    @pytest.mark.usefixtures("cascading")
    def test_deleting_the_old_name_finds_it_gone_and_the_rename_whole(
        self, tmp_path: Path, project_warehouse: JsonProjectWarehouse
    ) -> None:
        # Act
        with pytest.raises(ProjectNotFoundError):
            project_warehouse.delete("acme", cascade=True)

        # Assert
        networks = JsonNetworkWarehouse(tmp_path)
        projects = JsonProjectWarehouse(tmp_path, networks)
        assert projects.get("zenith").project == _project("zenith", "2030 pathways")
        assert networks.list() == [RENAMED]
        held = networks.get_version(RENAMED).network.find_component(
            ComponentKey(name="gas", component_type="Generator")
        )
        assert held is not None
        assert {
            parameter.attribute: tuple(parameter.values.tolist()) for parameter in held.parameters
        }["p"] == _long_values()


class TestAWriteMeetingAPendingRename:
    """``project_warehouse`` was built before the intent, so it plays a second process that
    never rolled the rename forward."""

    @pytest.fixture(params=list(_WHERE_A_RENAME_CAN_STOP))
    def interrupted(
        self,
        request: pytest.FixtureRequest,
        project_warehouse: JsonProjectWarehouse,
        network_warehouse: JsonNetworkWarehouse,
    ) -> VersionId:
        """The network's version id before the rename."""
        project_warehouse.create(_project(description="2030 pathways"))
        version_id = network_warehouse.add(_network_with_a_long_series(), "v1").version_id
        owner, name, stop = _WHERE_A_RENAME_CAN_STOP[str(request.param)]
        with pytest.MonkeyPatch.context() as stopping:
            stopping.setattr(owner, name, stop)
            with pytest.raises(OSError):
                project_warehouse.rename("acme", "zenith")
        return version_id

    def _reopen(self, root: Path) -> tuple[JsonProjectWarehouse, JsonNetworkWarehouse]:
        networks = JsonNetworkWarehouse(root)
        return JsonProjectWarehouse(root, networks), networks

    def test_adding_a_network_under_the_old_name_leaves_the_moved_one(
        self, tmp_path: Path, network_warehouse: JsonNetworkWarehouse, interrupted: VersionId
    ) -> None:
        # Act
        with pytest.raises(ProjectNotFoundError):
            network_warehouse.add(_network(), "v1")

        # Assert
        _, networks = self._reopen(tmp_path)
        assert networks.list() == [RENAMED]
        assert networks.get_version(RENAMED).version.version_id == interrupted
        moved = build_network_record_path(tmp_path, "zenith", "baseline")
        assert len(list_series_directories(moved)) == 1

    def _assert_the_rename_is_whole(self, root: Path) -> None:
        projects, networks = self._reopen(root)
        assert projects.get("zenith").project == _project("zenith", "2030 pathways")
        assert [record.key for record in projects.list_network_records("zenith")] == [RENAMED]

    @pytest.mark.usefixtures("interrupted")
    def test_creating_the_target_is_refused_and_overwrites_nothing(
        self, tmp_path: Path, project_warehouse: JsonProjectWarehouse
    ) -> None:
        # Act
        with pytest.raises(ProjectAlreadyExistsError):
            project_warehouse.create(_project("zenith", "a stranger"))

        # Assert
        self._assert_the_rename_is_whole(tmp_path)

    @pytest.mark.usefixtures("interrupted")
    def test_renaming_onto_the_target_is_refused_and_overwrites_nothing(
        self, tmp_path: Path, project_warehouse: JsonProjectWarehouse
    ) -> None:
        # Arrange
        project_warehouse.create(_project("other", "a stranger"))

        # Act
        with pytest.raises(ProjectAlreadyExistsError):
            project_warehouse.rename("other", "zenith")

        # Assert
        self._assert_the_rename_is_whole(tmp_path)

    @pytest.mark.usefixtures("interrupted")
    def test_a_new_project_under_the_old_name_keeps_its_own_networks(
        self,
        tmp_path: Path,
        project_warehouse: JsonProjectWarehouse,
        network_warehouse: JsonNetworkWarehouse,
    ) -> None:
        # Act
        project_warehouse.create(_project("acme", "a new acme"))
        network_warehouse.add(_network("acme", "fresh"), "v1")

        # Assert
        self._assert_the_rename_is_whole(tmp_path)
        _, networks = self._reopen(tmp_path)
        assert networks.list("acme") == [NetworkKey(project="acme", name="fresh")]

    @pytest.mark.usefixtures("interrupted")
    def test_deleting_the_old_name_finds_it_gone(
        self, tmp_path: Path, project_warehouse: JsonProjectWarehouse
    ) -> None:
        # Act
        with pytest.raises(ProjectNotFoundError):
            project_warehouse.delete("acme")

        # Assert
        self._assert_the_rename_is_whole(tmp_path)

    @pytest.mark.usefixtures("interrupted")
    def test_updating_the_target_survives_a_later_construction(
        self, tmp_path: Path, project_warehouse: JsonProjectWarehouse
    ) -> None:
        # Act
        project_warehouse.update(_project("zenith", "edited"))

        # Assert
        projects, _ = self._reopen(tmp_path)
        assert projects.get("zenith").project == _project("zenith", "edited")
        assert [record.key for record in projects.list_network_records("zenith")] == [RENAMED]

    @pytest.mark.usefixtures("interrupted")
    def test_updating_the_old_name_finds_it_gone(
        self, tmp_path: Path, project_warehouse: JsonProjectWarehouse
    ) -> None:
        # Act
        with pytest.raises(ProjectNotFoundError):
            project_warehouse.update(_project("acme", "edited"))

        # Assert
        self._assert_the_rename_is_whole(tmp_path)

    @pytest.mark.usefixtures("interrupted")
    def test_renaming_the_target_onward_carries_every_network(
        self, tmp_path: Path, project_warehouse: JsonProjectWarehouse
    ) -> None:
        # Act
        project_warehouse.rename("zenith", "apex")

        # Assert
        projects, networks = self._reopen(tmp_path)
        assert projects.get("apex").project == _project("apex", "2030 pathways")
        assert not projects.exists("zenith")
        assert networks.list() == [NetworkKey(project="apex", name="baseline")]
