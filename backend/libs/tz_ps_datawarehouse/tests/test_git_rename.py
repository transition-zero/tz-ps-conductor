from __future__ import annotations

from datetime import UTC, datetime
from pathlib import Path
from shutil import rmtree
from typing import NamedTuple

import pytest
from tz_ps_datawarehouse import (
    NetworkNotFoundError,
    ProjectAlreadyExistsError,
    ProjectNotFoundError,
)
from tz_ps_datawarehouse.adapters.outbound.git_document_store import _git, _git_rename, _json_rename
from tz_ps_datawarehouse.adapters.outbound.git_document_store._json_mirror import ProjectMirror
from tz_ps_datawarehouse.adapters.outbound.git_document_store._network_index_sync import (
    CurrentNetworkIndex,
)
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
    VersionId,
)

KEY = NetworkKey(project="acme", name="baseline")
RENAMED = NetworkKey(project="zenith", name="baseline")
LONG_AGO = datetime(2000, 1, 1, tzinfo=UTC)


@pytest.fixture(autouse=True)
def clear_registry(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr("tz_ps_models.framework._frameworks", {})


class Pair(NamedTuple):
    projects: GitJsonProjectWarehouse
    networks: GitJsonNetworkWarehouse


def _git_pair(root: Path) -> Pair:
    networks = GitJsonNetworkWarehouse(root)
    return Pair(GitJsonProjectWarehouse(root, networks), networks)


def _long_values() -> tuple[float, ...]:
    return tuple(float(index) for index in range(DEFAULT_MAX_INLINE_SERIES_LENGTH + 1))


def _network(project: str = "acme", name: str = "baseline") -> NetworkModel:
    """Its series is long enough to go to a partition."""
    values = _long_values()
    network = NetworkModel(project_name=project, name=name, framework_name="pypsa")
    network.timesteps = tuple(f"t{index}" for index in range(len(values)))
    generator = ComponentModel(name="gas", component_type="Generator")
    network.add_or_replace(generator)
    generator.set_parameter(Parameter(attribute="p", values=values), check_capability=False)
    return network


def _seed(root: Path) -> tuple[Pair, list[VersionId]]:
    """A described project whose one network has two versions."""
    git = _git_pair(root)
    git.projects.create(ProjectModel(name="acme", description="2030 pathways"))
    first = git.networks.add(_network(), "v1").version_id
    edited = _network()
    edited.add_or_replace(ComponentModel(name="b1", component_type="Bus"))
    second = git.networks.update(KEY, edited, "v2").version_id
    return git, [first, second]


def _read_series(networks: GitJsonNetworkWarehouse, key: NetworkKey) -> object:
    held = networks.get_version(key).network.find_component(
        ComponentKey(name="gas", component_type="Generator")
    )
    assert held is not None
    return {parameter.attribute: tuple(parameter.values.tolist()) for parameter in held.parameters}[
        "p"
    ]


class TestTheRenameCommits:
    def test_every_earlier_version_reads_back_under_the_new_key(self, tmp_path: Path) -> None:
        # Arrange
        git, earlier = _seed(tmp_path)

        # Act
        git.projects.rename("acme", "zenith")

        # Assert
        for version_id in earlier:
            found = git.networks.get_version(RENAMED, version_id=version_id)
            assert found.network.network_key == RENAMED
            assert found.version.version_id == version_id

    def test_each_network_gains_one_version_built_on_its_current_one(self, tmp_path: Path) -> None:
        # Arrange
        git, earlier = _seed(tmp_path)

        # Act
        git.projects.rename("acme", "zenith")

        # Assert
        versions = git.networks.list_versions(RENAMED)
        assert [each.version_id for each in versions[:-1]] == earlier
        added = versions[-1]
        assert (added.title, added.description) == ("Rename project", "from 'acme' to 'zenith'")
        assert added.parent_version_id == earlier[-1]
        assert added.version_number == 3
        assert git.networks.get_version(RENAMED).version.version_id == added.version_id

    def test_the_network_rename_reuses_every_partition_its_parent_holds(
        self, tmp_path: Path
    ) -> None:
        # Arrange
        git, earlier = _seed(tmp_path)

        # Act
        git.projects.rename("acme", "zenith")

        # Assert
        added = git.networks.list_versions(RENAMED)[-1].version_id
        assert _read_the_series_tree(tmp_path, added) == _read_the_series_tree(
            tmp_path, earlier[-1]
        )
        assert _read_series(git.networks, RENAMED) == _long_values()

    def test_the_project_rename_is_a_commit_on_the_old_tip(self, tmp_path: Path) -> None:
        # Arrange
        git, _ = _seed(tmp_path)
        old_tip = _find_project_tip(tmp_path, "acme")

        # Act
        git.projects.rename("acme", "zenith")

        # Assert
        new_tip = _find_project_tip(tmp_path, "zenith")
        assert new_tip is not None
        metadata = _git.read_commit_metadata(tmp_path, new_tip)
        assert (metadata.title, metadata.description) == (
            "Rename project",
            "from 'acme' to 'zenith'",
        )
        assert metadata.parent_sha == old_tip
        assert _find_project_tip(tmp_path, "acme") is None

    def test_no_ref_is_left_under_the_old_name(self, tmp_path: Path) -> None:
        # Arrange
        git, _ = _seed(tmp_path)

        # Act
        git.projects.rename("acme", "zenith")

        # Assert
        old_segment = encode_project_segment("acme")
        assert [
            ref
            for ref, _ in _git.list_refs(tmp_path, f"{_git.REF_ROOT}/")
            if f"/{old_segment}/" in ref or ref.endswith(old_segment)
        ] == []


def _read_the_series_tree(root: Path, commit_sha: str) -> str | None:
    return _git.find_ref_sha(root, f"{commit_sha}:series")


def _find_project_tip(root: Path, name: str) -> str | None:
    return _git.find_ref_sha(
        root, GitJsonProjectWarehouse.build_project_current_ref(encode_project_segment(name))
    )


def _refuse(*args: object, **kwargs: object) -> None:
    raise OSError("the process stopped here")


_WHERE_A_RENAME_CAN_STOP = {
    "after its intent": (_json_rename, "write_intent"),
    "during the mirror step": (_json_rename, "move_network"),
    "before the mirror's alias": (_json_rename, "add_alias"),
    "between the mirror step and the ref transaction": (_git_rename, "_update_every_ref"),
    "between the ref transaction and the restamp": (_json_rename, "replace_alias"),
    "before the restamp is recorded": (_git_rename, "_record_the_restamp"),
}


def _interrupt_a_rename(git: Pair, stop_at: str) -> None:
    owner, name = _WHERE_A_RENAME_CAN_STOP[stop_at]
    with pytest.MonkeyPatch.context() as stopping:
        stopping.setattr(owner, name, _refuse)
        with pytest.raises(OSError):
            git.projects.rename("acme", "zenith")


_IMPORT_TITLES = {"", "Imported from existing warehouse", "Imported an update made outside git"}


class TestAnInterruptedRename:
    @pytest.fixture(params=list(_WHERE_A_RENAME_CAN_STOP))
    def earlier(self, request: pytest.FixtureRequest, tmp_path: Path) -> list[VersionId]:
        """The network's version ids before the rename."""
        git, versions = _seed(tmp_path)
        _interrupt_a_rename(git, str(request.param))
        return versions

    def test_the_project_goes_by_its_new_name(
        self, tmp_path: Path, earlier: list[VersionId]
    ) -> None:
        # Act
        git = _git_pair(tmp_path)

        # Assert
        assert git.projects.get("zenith").project == ProjectModel(
            name="zenith", description="2030 pathways"
        )
        assert [record.project.name for record in git.projects.list()] == ["", "zenith"]

    def test_the_network_gains_only_the_rename_and_imports_nothing(
        self, tmp_path: Path, earlier: list[VersionId]
    ) -> None:
        # Act
        git = _git_pair(tmp_path)

        # Assert
        assert git.networks.list() == [RENAMED]
        versions = git.networks.list_versions(RENAMED)
        assert [each.version_id for each in versions[:-1]] == earlier
        assert [each.title for each in versions[-1:]] == ["Rename project"]
        assert _read_series(git.networks, RENAMED) == _long_values()

    def test_nothing_is_imported_under_either_name(
        self, tmp_path: Path, earlier: list[VersionId]
    ) -> None:
        # Act
        git = _git_pair(tmp_path)

        # Assert
        titles = {each.title for each in git.networks.list_versions(RENAMED)}
        assert titles.isdisjoint(_IMPORT_TITLES)
        assert not git.projects.exists("acme")
        assert git.networks.list("acme") == []

    def test_the_alias_is_recorded(self, tmp_path: Path, earlier: list[VersionId]) -> None:
        # Act
        git = _git_pair(tmp_path)

        # Assert
        assert git.projects.find_renamed_project("acme", as_of=LONG_AGO) == "zenith"

    def test_a_third_construction_changes_nothing(
        self, tmp_path: Path, earlier: list[VersionId]
    ) -> None:
        # Arrange
        _git_pair(tmp_path)
        before = _git.list_refs(tmp_path, f"{_git.REF_ROOT}/")

        # Act
        _git_pair(tmp_path)

        # Assert
        assert _git.list_refs(tmp_path, f"{_git.REF_ROOT}/") == before


class TestAWriteMeetingAPendingRename:
    """The pair was built before the rename stopped, so it plays a process that never
    rolled it forward."""

    @pytest.fixture(params=list(_WHERE_A_RENAME_CAN_STOP))
    def interrupted(self, request: pytest.FixtureRequest, tmp_path: Path) -> Pair:
        git, _ = _seed(tmp_path)
        _interrupt_a_rename(git, str(request.param))
        return git

    def _assert_the_rename_is_whole(self, root: Path) -> None:
        git = _git_pair(root)
        assert git.projects.get("zenith").project == ProjectModel(
            name="zenith", description="2030 pathways"
        )
        assert [record.key for record in git.projects.list_network_records("zenith")] == [RENAMED]

    def test_creating_the_target_is_refused_and_overwrites_nothing(
        self, tmp_path: Path, interrupted: Pair
    ) -> None:
        # Act
        with pytest.raises(ProjectAlreadyExistsError):
            interrupted.projects.create(ProjectModel(name="zenith", description="a stranger"))

        # Assert
        self._assert_the_rename_is_whole(tmp_path)

    def test_renaming_onto_the_target_is_refused_and_overwrites_nothing(
        self, tmp_path: Path, interrupted: Pair
    ) -> None:
        # Arrange
        interrupted.projects.create(ProjectModel(name="other", description="a stranger"))

        # Act
        with pytest.raises(ProjectAlreadyExistsError):
            interrupted.projects.rename("other", "zenith")

        # Assert
        self._assert_the_rename_is_whole(tmp_path)

    def test_a_new_project_under_the_old_name_keeps_its_own_networks(
        self, tmp_path: Path, interrupted: Pair
    ) -> None:
        # Act
        interrupted.projects.create(ProjectModel(name="acme", description="a new acme"))
        interrupted.networks.add(_network("acme", "fresh"), "v1")

        # Assert
        self._assert_the_rename_is_whole(tmp_path)
        assert _git_pair(tmp_path).networks.list("acme") == [
            NetworkKey(project="acme", name="fresh")
        ]

    def test_deleting_the_old_name_finds_it_gone(self, tmp_path: Path, interrupted: Pair) -> None:
        # Act
        with pytest.raises(ProjectNotFoundError):
            interrupted.projects.delete("acme")

        # Assert
        self._assert_the_rename_is_whole(tmp_path)

    def test_updating_the_target_survives_a_later_construction(
        self, tmp_path: Path, interrupted: Pair
    ) -> None:
        # Act
        interrupted.projects.update(ProjectModel(name="zenith", description="edited"))

        # Assert
        git = _git_pair(tmp_path)
        assert git.projects.get("zenith").project == ProjectModel(
            name="zenith", description="edited"
        )
        assert [record.project.name for record in git.projects.list()] == ["", "zenith"]

    def test_updating_the_old_name_finds_it_gone(self, tmp_path: Path, interrupted: Pair) -> None:
        # Act
        with pytest.raises(ProjectNotFoundError):
            interrupted.projects.update(ProjectModel(name="acme", description="edited"))

        # Assert
        self._assert_the_rename_is_whole(tmp_path)
        assert not _git_pair(tmp_path).projects.exists("acme")

    def test_adding_a_network_under_the_old_name_is_refused_and_moves_nothing(
        self, tmp_path: Path, interrupted: Pair
    ) -> None:
        # Act
        with pytest.raises(ProjectNotFoundError):
            interrupted.networks.add(_network(), "v1")

        # Assert
        self._assert_the_rename_is_whole(tmp_path)
        assert _git_pair(tmp_path).networks.list() == [RENAMED]

    def test_saving_a_network_under_the_old_name_is_refused_and_resurrects_nothing(
        self, tmp_path: Path, interrupted: Pair
    ) -> None:
        # Arrange
        edited = _network()
        edited.add_or_replace(ComponentModel(name="b2", component_type="Bus"))

        # Act
        with pytest.raises(NetworkNotFoundError):
            interrupted.networks.update(KEY, edited, "v3")

        # Assert
        self._assert_the_rename_is_whole(tmp_path)
        git = _git_pair(tmp_path)
        assert git.networks.list() == [RENAMED]
        assert not git.projects.exists("acme")
        titles = {each.title for each in git.networks.list_versions(RENAMED)}
        assert titles.isdisjoint(_IMPORT_TITLES)

    def test_deleting_a_network_of_the_old_name_finds_it_gone(
        self, tmp_path: Path, interrupted: Pair
    ) -> None:
        # Act
        with pytest.raises(NetworkNotFoundError):
            interrupted.networks.delete(KEY)

        # Assert
        self._assert_the_rename_is_whole(tmp_path)
        assert _read_series(_git_pair(tmp_path).networks, RENAMED) == _long_values()

    def test_deleting_the_old_name_with_its_networks_finds_it_gone(
        self, tmp_path: Path, interrupted: Pair
    ) -> None:
        # Act
        with pytest.raises(ProjectNotFoundError):
            interrupted.projects.delete("acme", cascade=True)

        # Assert
        self._assert_the_rename_is_whole(tmp_path)
        assert _read_series(_git_pair(tmp_path).networks, RENAMED) == _long_values()

    def test_deleting_the_target_with_its_networks_leaves_neither_name(
        self, tmp_path: Path, interrupted: Pair
    ) -> None:
        # Act
        interrupted.projects.delete("zenith", cascade=True)

        # Assert
        git = _git_pair(tmp_path)
        assert [record.project.name for record in git.projects.list()] == [""]
        assert git.networks.list() == []

    def test_renaming_the_target_onward_carries_every_network(
        self, tmp_path: Path, interrupted: Pair
    ) -> None:
        # Act
        interrupted.projects.rename("zenith", "apex")

        # Assert
        git = _git_pair(tmp_path)
        assert git.projects.get("apex").project == ProjectModel(
            name="apex", description="2030 pathways"
        )
        assert not git.projects.exists("zenith")
        assert git.networks.list() == [NetworkKey(project="apex", name="baseline")]


class TestACascadeMeetingARenameStoppedAfterItLooked:
    """Another process stops a rename of the project after the cascade has finished the
    pending renames, and before it takes the project lock."""

    @pytest.fixture(params=list(_WHERE_A_RENAME_CAN_STOP))
    def cascading(
        self, request: pytest.FixtureRequest, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
    ) -> Pair:
        git, _ = _seed(tmp_path)
        other_process = _git_pair(tmp_path)
        real_finish = _git_rename.finish_the_pending_renames_naming
        stopped: list[str] = []

        def finishing_then_a_rename_stops(
            root: Path, mirror: ProjectMirror, *names: str, index: CurrentNetworkIndex
        ) -> None:
            real_finish(root, mirror, *names, index=index)
            if not stopped:
                stopped.append(str(request.param))
                _interrupt_a_rename(other_process, str(request.param))

        monkeypatch.setattr(
            _git_rename, "finish_the_pending_renames_naming", finishing_then_a_rename_stops
        )
        return git

    def test_deleting_the_old_name_finds_it_gone_and_the_rename_whole(
        self, tmp_path: Path, cascading: Pair
    ) -> None:
        # Act
        with pytest.raises(ProjectNotFoundError):
            cascading.projects.delete("acme", cascade=True)

        # Assert
        git = _git_pair(tmp_path)
        assert git.projects.get("zenith").project == ProjectModel(
            name="zenith", description="2030 pathways"
        )
        assert git.networks.list() == [RENAMED]
        assert _read_series(git.networks, RENAMED) == _long_values()


class _Abandoned(NamedTuple):
    interrupted: Pair
    version_id: VersionId


class TestAVersionDeleteMeetingAPendingRename:
    """As ``TestAWriteMeetingAPendingRename``, the pair plays a process that never rolled
    the rename forward."""

    @pytest.fixture(params=list(_WHERE_A_RENAME_CAN_STOP))
    def abandoned(self, request: pytest.FixtureRequest, tmp_path: Path) -> _Abandoned:
        """A version nothing derives from and current does not name, so a delete of it
        would succeed if it reached the refs."""
        git, (first, second) = _seed(tmp_path)
        git.networks.update(KEY, _network(), "v3", parent_version_id=first)
        _interrupt_a_rename(git, str(request.param))
        return _Abandoned(git, second)

    def test_deleting_a_version_of_the_old_name_finds_it_gone(
        self, tmp_path: Path, abandoned: _Abandoned
    ) -> None:
        # Act
        with pytest.raises(NetworkNotFoundError):
            abandoned.interrupted.networks.delete_version(KEY, abandoned.version_id)

        # Assert
        git = _git_pair(tmp_path)
        assert git.networks.list() == [RENAMED]
        found = git.networks.get_record(RENAMED, version_id=abandoned.version_id)
        assert found.version.version_id == abandoned.version_id


def test_a_roll_forward_leaves_a_project_non_versioned_made_under_the_old_name(
    tmp_path: Path,
) -> None:
    # Arrange
    git, _ = _seed(tmp_path)
    _interrupt_a_rename(git, "between the mirror step and the ref transaction")
    non_versioned_networks = JsonNetworkWarehouse(tmp_path)
    non_versioned = JsonProjectWarehouse(tmp_path, non_versioned_networks)
    non_versioned.create(ProjectModel(name="acme", description="a new acme"))
    non_versioned_networks.add(_network("acme", "fresh"), "v1")

    # Act
    reopened = _git_pair(tmp_path)

    # Assert
    assert reopened.projects.get("acme").project.description == "a new acme"
    assert reopened.networks.list() == [NetworkKey(project="acme", name="fresh"), RENAMED]


def test_a_rename_leaves_no_mirror_record_under_the_old_name(tmp_path: Path) -> None:
    # Arrange
    git, _ = _seed(tmp_path)

    # Act
    git.projects.rename("acme", "zenith")

    # Assert
    projects_directory = tmp_path / "projects"
    old = projects_directory / encode_project_segment("acme")
    assert not (old / "project.json").exists()
    assert not (old / "networks" / encode_segment("baseline") / "network.json").exists()


class TestANonVersionedChangeAfterAStoppedRename:
    """The rename stopped before its mirror step, and NON_VERSIONED then changed the old
    project: the newer edit wins, as it does for any record changed outside git."""

    def _non_versioned(self, root: Path) -> JsonProjectWarehouse:
        return JsonProjectWarehouse(root, JsonNetworkWarehouse(root))

    def test_a_non_versioned_rename_is_kept(self, tmp_path: Path) -> None:
        # Arrange
        git, _ = _seed(tmp_path)
        _interrupt_a_rename(git, "after its intent")
        self._non_versioned(tmp_path).rename("acme", "other")

        # Act
        reopened = _git_pair(tmp_path)

        # Assert
        assert [record.project.name for record in reopened.projects.list()] == ["", "other"]
        assert reopened.networks.list() == [NetworkKey(project="other", name="baseline")]

    def test_a_non_versioned_delete_is_kept(self, tmp_path: Path) -> None:
        # Arrange
        git = _git_pair(tmp_path)
        git.projects.create(ProjectModel(name="acme", description="2030 pathways"))
        _interrupt_a_rename(git, "after its intent")
        self._non_versioned(tmp_path).delete("acme")

        # Act
        reopened = _git_pair(tmp_path)

        # Assert
        assert [record.project.name for record in reopened.projects.list()] == [""]

    def test_a_missing_mirror_root_still_renames(self, tmp_path: Path) -> None:
        # Arrange
        git, _ = _seed(tmp_path)
        _interrupt_a_rename(git, "after its intent")
        rmtree(tmp_path / "projects")

        # Act
        reopened = _git_pair(tmp_path)

        # Assert
        assert reopened.projects.get("zenith").project == ProjectModel(
            name="zenith", description="2030 pathways"
        )

    def test_a_project_never_mirrored_is_still_renamed(self, tmp_path: Path) -> None:
        # Arrange
        git, _ = _seed(tmp_path)
        _interrupt_a_rename(git, "after its intent")
        (tmp_path / "projects" / encode_project_segment("acme") / "project.json").unlink()
        _git.delete_refs(tmp_path, [_git.build_project_mirror_ref(encode_project_segment("acme"))])

        # Act
        reopened = _git_pair(tmp_path)

        # Assert
        assert reopened.projects.get("zenith").project == ProjectModel(
            name="zenith", description="2030 pathways"
        )


class TestAStoppedRename:
    @pytest.mark.parametrize(
        "stop_at",
        [
            each
            for each in _WHERE_A_RENAME_CAN_STOP
            if each != "after its intent"  # the old project is still there to refuse it
        ],
    )
    def test_a_project_non_versioned_made_under_the_old_name_keeps_its_runs(
        self, tmp_path: Path, stop_at: str
    ) -> None:
        # Arrange
        git, _ = _seed(tmp_path)
        _interrupt_a_rename(git, stop_at)
        JsonProjectWarehouse(tmp_path, JsonNetworkWarehouse(tmp_path)).create(
            ProjectModel(name="acme", description="a new acme")
        )
        solved_at = datetime.now(UTC)

        # Act
        reopened = _git_pair(tmp_path)

        # Assert
        assert reopened.projects.find_renamed_project("acme", as_of=solved_at) is None

    def test_the_mirror_and_git_keep_one_stamp(self, tmp_path: Path) -> None:
        # Arrange
        git, _ = _seed(tmp_path)
        update = _git_rename._update_every_ref
        calls: list[int] = []

        def stop_at_the_second(*args: object, **kwargs: object) -> None:
            calls.append(1)
            if len(calls) == 2:
                raise OSError("the process stopped here")
            update(*args, **kwargs)  # type: ignore[arg-type]

        with pytest.MonkeyPatch.context() as stopping:
            stopping.setattr(_git_rename, "_update_every_ref", stop_at_the_second)
            with pytest.raises(OSError):
                git.projects.rename("acme", "zenith")

        # Act
        _git_pair(tmp_path)

        # Assert
        in_git = _git_rename.read_aliases(tmp_path)
        assert len(in_git) == 1
        assert in_git == _json_rename.read_aliases(tmp_path)
