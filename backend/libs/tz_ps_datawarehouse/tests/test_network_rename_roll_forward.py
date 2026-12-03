"""A network rename stopped part way is finished, not lost, on each adapter that renames."""

from __future__ import annotations

import os
from collections.abc import Callable, Sequence
from pathlib import Path

import pytest
from tz_ps_datawarehouse import NetworkAlreadyExistsError, NetworkNotFoundError
from tz_ps_datawarehouse.adapters.outbound.git_document_store import (
    _git,
    _git_network_rename,
    _json_network_rename,
    _paths,
)
from tz_ps_datawarehouse.adapters.outbound.git_document_store.git_json_network_warehouse import (
    GitJsonNetworkWarehouse,
)
from tz_ps_datawarehouse.adapters.outbound.git_document_store.git_json_project_warehouse import (
    GitJsonProjectWarehouse,
)
from tz_ps_datawarehouse.adapters.outbound.git_document_store.json_dashboard_warehouse import (
    JsonDashboardWarehouse,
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
    Dashboard,
    NetworkKey,
    NetworkModel,
    Parameter,
    ProjectModel,
    TextCard,
)

OLD = NetworkKey(project="acme", name="baseline")
NEW = NetworkKey(project="acme", name="central")
EDIT = ComponentKey(name="edit", component_type="Bus")
VALUES = tuple(float(index) for index in range(DEFAULT_MAX_INLINE_SERIES_LENGTH + 1))


@pytest.fixture(autouse=True)
def clear_registry(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr("tz_ps_models.framework._frameworks", {})


def _network(key: NetworkKey) -> NetworkModel:
    """Its series is long enough to go to a partition."""
    network = NetworkModel(project_name=key.project, name=key.name, framework_name="pypsa")
    network.timesteps = tuple(f"t{index}" for index in range(len(VALUES)))
    generator = ComponentModel(name="gas", component_type="Generator")
    network.add_or_replace(generator)
    generator.set_parameter(Parameter(attribute="p", values=VALUES), check_capability=False)
    return network


def _read_values(networks: JsonNetworkWarehouse | GitJsonNetworkWarehouse) -> tuple[float, ...]:
    held = networks.get_version(NEW).network.find_component(
        ComponentKey(name="gas", component_type="Generator")
    )
    assert held is not None
    return {parameter.attribute: tuple(parameter.values.tolist()) for parameter in held.parameters}[
        "p"
    ]


_SEED = (
    Dashboard(
        id="default",
        name="Overview",
        is_default=True,
        needs_results=False,
        revision="first",
        cards=(TextCard(id="note", kind="text", cols=6, rows=2, heading="Heading", note=""),),
    ),
)


_OTHER = _SEED[0].model_copy(update={"name": "Other", "revision": "other"})


def _keep(held: Sequence[Dashboard]) -> Sequence[Dashboard]:
    return held


def _stop(*args: object, **kwargs: object) -> None:
    raise OSError("the process stopped here")


def _edited_network(key: NetworkKey) -> NetworkModel:
    network = _network(key)
    network.add_or_replace(ComponentModel(name=EDIT.name, component_type=EDIT.component_type))
    return network


def _stop_replacing(patch: pytest.MonkeyPatch, is_the_step: Callable[[Path, Path], bool]) -> None:
    """As Windows refuses a rename while another process holds the file open."""
    replace = os.replace

    def replace_unless_the_step(source: str | Path, target: str | Path) -> None:
        if is_the_step(Path(source), Path(target)):
            raise PermissionError("another process holds the file open")
        replace(source, target)

    patch.setattr(os, "replace", replace_unless_the_step)


def _stop_moving_the_series(patch: pytest.MonkeyPatch, old_record: Path) -> None:
    _stop_replacing(
        patch, lambda source, target: source.parent == old_record.parent and source.is_dir()
    )


def _stop_renaming_the_document(patch: pytest.MonkeyPatch, old_record: Path) -> None:
    _stop_replacing(patch, lambda source, target: target == old_record)


def _stop_retiring_the_old_document(patch: pytest.MonkeyPatch, old_record: Path) -> None:
    """By a move or by a delete."""
    _stop_replacing(patch, lambda source, target: source == old_record)
    unlink = Path.unlink

    def unlink_unless_the_old_document(path: Path, missing_ok: bool = False) -> None:
        if path == old_record:
            raise PermissionError("another process holds the file open")
        unlink(path, missing_ok=missing_ok)

    patch.setattr(Path, "unlink", unlink_unless_the_old_document)


def _stop_writing_the_alias(patch: pytest.MonkeyPatch, old_record: Path) -> None:
    patch.setattr(_json_network_rename, "write_alias", _stop)


def _stop_discarding_the_intent(patch: pytest.MonkeyPatch, old_record: Path) -> None:
    patch.setattr(_json_network_rename, "discard_intent", _stop)


_STOPS = [
    _stop_moving_the_series,
    _stop_renaming_the_document,
    _stop_retiring_the_old_document,
    _stop_writing_the_alias,
    _stop_discarding_the_intent,
]


def _seed_json(root: Path) -> JsonNetworkWarehouse:
    networks = JsonNetworkWarehouse(root)
    JsonProjectWarehouse(root, networks).create(ProjectModel(name="acme"))
    networks.add(_network(OLD), "create network")
    return networks


def _seed_git(root: Path) -> GitJsonNetworkWarehouse:
    networks = GitJsonNetworkWarehouse(root)
    GitJsonProjectWarehouse(root, networks).create(ProjectModel(name="acme"))
    networks.add(_network(OLD), "create network")
    return networks


class TestJson:
    @pytest.mark.parametrize("stopped_in", ["_rename_record", "write_alias"])
    def test_a_rename_stopped_after_its_intent_is_finished_by_the_next_construction(
        self, tmp_path: Path, monkeypatch: pytest.MonkeyPatch, stopped_in: str
    ) -> None:
        # Arrange
        networks = _seed_json(tmp_path)
        with monkeypatch.context() as patch:
            patch.setattr(_json_network_rename, stopped_in, _stop)
            with pytest.raises(OSError):
                networks.rename(OLD, NEW.name)

        # Act
        reopened = JsonNetworkWarehouse(tmp_path)

        # Assert
        assert reopened.list("acme") == [NEW]
        assert _read_values(reopened) == VALUES
        assert [alias.new_name for alias in reopened.list_aliases()] == ["central"]
        assert _json_network_rename.list_intents(tmp_path) == []

    def test_a_rename_stopped_after_its_intent_is_finished_by_the_next_add(
        self, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
    ) -> None:
        # Arrange
        networks = _seed_json(tmp_path)
        with monkeypatch.context() as patch:
            patch.setattr(_json_network_rename, "_rename_record", _stop)
            with pytest.raises(OSError):
                networks.rename(OLD, NEW.name)

        # Act
        networks.add(_network(OLD), "create network")

        # Assert
        assert networks.list("acme") == [OLD, NEW]

    @pytest.mark.parametrize("stop", _STOPS)
    def test_a_stopped_rename_never_leaves_the_network_under_both_names(
        self,
        tmp_path: Path,
        monkeypatch: pytest.MonkeyPatch,
        stop: Callable[[pytest.MonkeyPatch, Path], None],
    ) -> None:
        # Arrange
        networks = _seed_json(tmp_path)

        # Act
        with monkeypatch.context() as patch:
            stop(patch, _paths.build_network_record_path(tmp_path, OLD.project, OLD.name))
            with pytest.raises(OSError):
                networks.rename(OLD, NEW.name)

        # Assert
        assert [networks.exists(OLD), networks.exists(NEW)].count(True) == 1

    @pytest.mark.parametrize("stop", _STOPS)
    def test_an_edit_made_while_a_stopped_rename_is_pending_is_kept_by_the_roll_forward(
        self,
        tmp_path: Path,
        monkeypatch: pytest.MonkeyPatch,
        stop: Callable[[pytest.MonkeyPatch, Path], None],
    ) -> None:
        # Arrange
        networks = _seed_json(tmp_path)
        with monkeypatch.context() as patch:
            stop(patch, _paths.build_network_record_path(tmp_path, OLD.project, OLD.name))
            with pytest.raises(OSError):
                networks.rename(OLD, NEW.name)
        held = NEW if networks.exists(NEW) else OLD
        networks.update(held, _edited_network(held), "an edit")

        # Act
        networks.rename_every_pending_network("acme")

        # Assert
        assert networks.list("acme") == [NEW]
        assert networks.get_version(NEW).network.find_component(EDIT) is not None
        assert _read_values(networks) == VALUES
        assert _json_network_rename.list_intents(tmp_path) == []

    def test_an_intent_finished_between_listing_and_reading_is_skipped(
        self, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
    ) -> None:
        # Arrange
        networks = _seed_json(tmp_path)
        with monkeypatch.context() as patch:
            patch.setattr(_json_network_rename, "_rename_record", _stop)
            with pytest.raises(OSError):
                networks.rename(OLD, NEW.name)
        list_paths = _paths.list_network_rename_intent_paths

        def list_then_finish(root: Path) -> list[Path]:
            listed = list(list_paths(root))
            for path in listed:
                path.unlink()
            return listed

        monkeypatch.setattr(
            _json_network_rename, "list_network_rename_intent_paths", list_then_finish
        )

        # Act
        other = NetworkKey(project="acme", name="other")
        networks.add(_network(other), "create network")

        # Assert
        assert networks.list("acme") == [OLD, other]

    @pytest.mark.parametrize("stop", _STOPS)
    def test_the_dashboards_of_a_stopped_rename_answer_under_the_new_name_once_it_is_finished(
        self,
        tmp_path: Path,
        monkeypatch: pytest.MonkeyPatch,
        stop: Callable[[pytest.MonkeyPatch, Path], None],
    ) -> None:
        # Arrange
        networks = _seed_json(tmp_path)
        JsonDashboardWarehouse(tmp_path, networks).save(OLD, _keep, seed=_SEED)
        with monkeypatch.context() as patch:
            stop(patch, _paths.build_network_record_path(tmp_path, OLD.project, OLD.name))
            with pytest.raises(OSError):
                networks.rename(OLD, NEW.name)

        # Act
        reopened = JsonNetworkWarehouse(tmp_path)

        # Assert
        dashboards = JsonDashboardWarehouse(tmp_path, reopened)
        assert (dashboards.find(NEW), dashboards.find(OLD)) == (_SEED, None)

    def test_a_dashboard_save_under_the_old_name_finishes_the_stopped_rename_first(
        self, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
    ) -> None:
        """The dashboards have moved and the record has not. A save from a fresh seed
        under the old name would be moved over them by the roll-forward."""
        # Arrange
        networks = _seed_json(tmp_path)
        dashboards = JsonDashboardWarehouse(tmp_path, networks)
        dashboards.save(OLD, _keep, seed=_SEED)
        with monkeypatch.context() as patch:
            _stop_renaming_the_document(
                patch, _paths.build_network_record_path(tmp_path, OLD.project, OLD.name)
            )
            with pytest.raises(OSError):
                networks.rename(OLD, NEW.name)

        # Act
        with pytest.raises(NetworkNotFoundError):
            dashboards.save(OLD, _keep, seed=(_OTHER,))

        # Assert
        assert (dashboards.find(NEW), dashboards.find(OLD)) == (_SEED, None)
        assert _json_network_rename.list_intents(tmp_path) == []

    def test_a_dashboard_read_under_the_old_name_finishes_the_stopped_rename_first(
        self, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
    ) -> None:
        # Arrange
        networks = _seed_json(tmp_path)
        dashboards = JsonDashboardWarehouse(tmp_path, networks)
        dashboards.save(OLD, _keep, seed=_SEED)
        with monkeypatch.context() as patch:
            _stop_renaming_the_document(
                patch, _paths.build_network_record_path(tmp_path, OLD.project, OLD.name)
            )
            with pytest.raises(OSError):
                networks.rename(OLD, NEW.name)

        # Act
        found = dashboards.find(OLD)

        # Assert
        assert found is None
        assert _json_network_rename.list_intents(tmp_path) == []
        assert networks.list("acme") == [NEW]

    def test_a_finished_rename_never_replaces_dashboards_already_under_the_new_name(
        self, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
    ) -> None:
        # Arrange
        networks = _seed_json(tmp_path)
        dashboards = JsonDashboardWarehouse(tmp_path, networks)
        dashboards.save(OLD, _keep, seed=_SEED)
        old_record = _paths.build_network_record_path(tmp_path, OLD.project, OLD.name)
        with monkeypatch.context() as patch:
            _stop_renaming_the_document(patch, old_record)
            with pytest.raises(OSError):
                networks.rename(OLD, NEW.name)
        _paths.build_dashboards_path(old_record).write_text('{"dashboards": []}', encoding="utf-8")

        # Act
        reopened = JsonNetworkWarehouse(tmp_path)

        # Assert
        assert JsonDashboardWarehouse(tmp_path, reopened).find(NEW) == _SEED
        assert not _paths.build_dashboards_path(old_record).exists()


class TestGit:
    def test_a_dashboard_save_under_the_old_name_finishes_the_stopped_rename_first(
        self, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
    ) -> None:
        """The mirror has moved and the refs have not, so git still holds the old name."""
        # Arrange
        networks = _seed_git(tmp_path)
        dashboards = JsonDashboardWarehouse(tmp_path, networks)
        dashboards.save(OLD, _keep, seed=_SEED)
        with monkeypatch.context() as patch:
            patch.setattr(_git_network_rename, "_build_alias_ref_update", _stop)
            with pytest.raises(OSError):
                networks.rename(OLD, NEW.name)

        # Act
        with pytest.raises(NetworkNotFoundError):
            dashboards.save(OLD, _keep, seed=(_OTHER,))

        # Assert
        assert (dashboards.find(NEW), dashboards.find(OLD)) == (_SEED, None)
        assert _git_network_rename.list_intents(tmp_path) == []

    def test_a_rename_carries_the_dashboards_of_a_network_whose_mirror_record_is_gone(
        self, tmp_path: Path
    ) -> None:
        # Arrange
        networks = _seed_git(tmp_path)
        dashboards = JsonDashboardWarehouse(tmp_path, networks)
        dashboards.save(OLD, _keep, seed=_SEED)
        old_record = _paths.build_network_record_path(tmp_path, OLD.project, OLD.name)
        old_record.unlink()

        # Act
        networks.rename(OLD, NEW.name)

        # Assert
        assert (dashboards.find(NEW), dashboards.find(OLD)) == (_SEED, None)
        assert not _paths.build_dashboards_path(old_record).exists()
        reopened = GitJsonNetworkWarehouse(tmp_path)
        assert reopened.exists(NEW)
        assert JsonDashboardWarehouse(tmp_path, reopened).find(NEW) == _SEED

    def test_the_dashboards_of_a_stopped_rename_answer_under_the_new_name_once_it_is_finished(
        self, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
    ) -> None:
        # Arrange
        networks = _seed_git(tmp_path)
        JsonDashboardWarehouse(tmp_path, networks).save(OLD, _keep, seed=_SEED)
        with monkeypatch.context() as patch:
            patch.setattr(_git_network_rename, "_build_alias_ref_update", _stop)
            with pytest.raises(OSError):
                networks.rename(OLD, NEW.name)

        # Act
        reopened = GitJsonNetworkWarehouse(tmp_path)

        # Assert
        dashboards = JsonDashboardWarehouse(tmp_path, reopened)
        assert (dashboards.find(NEW), dashboards.find(OLD)) == (_SEED, None)

    def test_a_rename_stopped_before_its_ref_transaction_is_finished_by_the_next_construction(
        self, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
    ) -> None:
        # Arrange
        networks = _seed_git(tmp_path)
        before = [version.version_id for version in networks.list_versions(OLD)]
        with monkeypatch.context() as patch:
            patch.setattr(_git_network_rename, "_build_alias_ref_update", _stop)
            with pytest.raises(OSError):
                networks.rename(OLD, NEW.name)

        # Act
        reopened = GitJsonNetworkWarehouse(tmp_path)

        # Assert
        assert reopened.list("acme") == [NEW]
        after = [version.version_id for version in reopened.list_versions(NEW)]
        assert after[: len(before)] == before
        assert len(after) == len(before) + 1
        assert _read_values(reopened) == VALUES
        assert [alias.new_name for alias in reopened.list_aliases()] == ["central"]
        assert _git_network_rename.list_intents(tmp_path) == []

    def test_a_rename_stopped_retiring_the_mirror_s_old_document_is_finished_on_reopening(
        self, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
    ) -> None:
        # Arrange
        networks = _seed_git(tmp_path)
        with monkeypatch.context() as patch:
            _stop_retiring_the_old_document(
                patch, _paths.build_network_record_path(tmp_path, OLD.project, OLD.name)
            )
            with pytest.raises(OSError):
                networks.rename(OLD, NEW.name)

        # Act
        reopened = GitJsonNetworkWarehouse(tmp_path)

        # Assert
        assert reopened.list("acme") == [NEW]
        assert _read_values(reopened) == VALUES
        assert JsonNetworkWarehouse(tmp_path).list("acme") == [NEW]

    def test_a_rename_stopped_before_its_ref_transaction_is_finished_by_the_next_add(
        self, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
    ) -> None:
        # Arrange
        networks = _seed_git(tmp_path)
        with monkeypatch.context() as patch:
            patch.setattr(_git_network_rename, "_build_alias_ref_update", _stop)
            with pytest.raises(OSError):
                networks.rename(OLD, NEW.name)

        # Act
        networks.add(_network(OLD), "create network")

        # Assert
        assert networks.list("acme") == [OLD, NEW]
        assert [alias.new_name for alias in networks.list_aliases()] == ["central"]

    def test_an_add_of_the_name_a_pending_rename_takes_finds_it_taken(
        self, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
    ) -> None:
        # Arrange
        networks = _seed_git(tmp_path)
        with monkeypatch.context() as patch:
            patch.setattr(_git_network_rename, "_build_alias_ref_update", _stop)
            with pytest.raises(OSError):
                networks.rename(OLD, NEW.name)

        # Act
        with pytest.raises(NetworkAlreadyExistsError):
            networks.add(_network(NEW), "create network")

        # Assert
        assert networks.list("acme") == [NEW]

    def test_a_write_to_the_old_name_while_a_rename_is_pending_finds_it_moved(
        self, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
    ) -> None:
        # Arrange
        networks = _seed_git(tmp_path)
        with monkeypatch.context() as patch:
            patch.setattr(_git_network_rename, "_build_alias_ref_update", _stop)
            with pytest.raises(OSError):
                networks.rename(OLD, NEW.name)

        # Act
        with pytest.raises(KeyError):
            networks.update(OLD, _network(OLD), "an edit")

        # Assert
        assert networks.list("acme") == [NEW]

    def test_a_rename_stopped_before_its_restamp_reached_git_keeps_one_stamp_in_both(
        self, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
    ) -> None:
        # Arrange
        networks = _seed_git(tmp_path)
        update = _git.update_refs
        calls: list[int] = []

        def stop_at_the_restamp(*args: object, **kwargs: object) -> None:
            calls.append(1)
            # The intent ref, the rename's transaction, the recorded restamp, the restamp.
            if len(calls) == 4:
                raise OSError("the process stopped here")
            update(*args, **kwargs)  # type: ignore[arg-type]

        with monkeypatch.context() as patch:
            patch.setattr(_git, "update_refs", stop_at_the_restamp)
            with pytest.raises(OSError):
                networks.rename(OLD, NEW.name)

        # Act
        reopened = GitJsonNetworkWarehouse(tmp_path)

        # Assert
        in_git = reopened.list_aliases()
        assert len(in_git) == 1
        assert in_git == _json_network_rename.read_aliases(tmp_path)
        assert _git_network_rename.list_intents(tmp_path) == []

    def test_the_mirror_reads_the_renamed_network_where_non_versioned_reads_it(
        self, tmp_path: Path
    ) -> None:
        # Arrange
        networks = _seed_git(tmp_path)

        # Act
        networks.rename(OLD, NEW.name)

        # Assert
        mirror = JsonNetworkWarehouse(tmp_path)
        assert mirror.list("acme") == [NEW]
        assert _read_values(mirror) == VALUES
        assert [alias.new_name for alias in mirror.list_aliases()] == ["central"]

    def test_a_reopen_after_a_rename_neither_imports_nor_deletes_anything(
        self, tmp_path: Path
    ) -> None:
        # Arrange
        networks = _seed_git(tmp_path)
        networks.rename(OLD, NEW.name)
        versions = [version.version_id for version in networks.list_versions(NEW)]

        # Act
        reopened = GitJsonNetworkWarehouse(tmp_path)

        # Assert
        assert reopened.list("acme") == [NEW]
        assert [version.version_id for version in reopened.list_versions(NEW)] == versions

    def test_a_rename_made_where_non_versioned_reads_reaches_git_s_aliases(
        self, tmp_path: Path
    ) -> None:
        # Arrange
        _seed_git(tmp_path)
        JsonNetworkWarehouse(tmp_path).rename(OLD, NEW.name)

        # Act
        reopened = GitJsonNetworkWarehouse(tmp_path)

        # Assert
        assert reopened.list("acme") == [NEW]
        assert [alias.new_name for alias in reopened.list_aliases()] == ["central"]
        assert _git.find_ref_sha(tmp_path, _git_network_rename.ALIASES_REF) is not None
