"""Run against each adapter through the `projects` fixture, so both agree on what a
ProjectWarehouse answers."""

from __future__ import annotations

import asyncio
import threading
import time
from collections.abc import Callable, Iterator
from concurrent.futures import Future, ThreadPoolExecutor, wait
from contextlib import contextmanager, suppress
from datetime import UTC, datetime
from pathlib import Path
from typing import Any, NamedTuple

import pytest
from sqlalchemy.ext.asyncio import AsyncConnection
from tz_ps_datawarehouse import (
    NetworkNotFoundError,
    NetworkWarehouse,
    ProjectAlreadyExistsError,
    ProjectHasNetworksError,
    ProjectNotFoundError,
    ProjectWarehouse,
)
from tz_ps_datawarehouse.config import DEFAULT_MAX_INLINE_SERIES_LENGTH
from tz_ps_models import (
    ComponentKey,
    ComponentModel,
    NetworkKey,
    NetworkModel,
    NulCharacterError,
    Parameter,
    ProjectModel,
    ProjectRecord,
)

_HELD_SECONDS = 30.0
"""Upper bound on how long a deliberately paused writer stays paused."""

_BLOCKED_SECONDS = 0.5
"""How long a blocked call is watched to prove it blocked. Every run waits it out."""


@pytest.fixture(autouse=True)
def clear_registry(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr("tz_ps_models.framework._frameworks", {})


def test_create_answers_a_record_whose_stamps_are_equal(projects: ProjectWarehouse) -> None:
    # Act
    record = projects.create(ProjectModel(name="acme", description="2030 pathways"))

    # Assert
    assert record.project == ProjectModel(name="acme", description="2030 pathways")
    assert record.created_at == record.updated_at


def test_update_moves_updated_at_and_not_created_at(projects: ProjectWarehouse) -> None:
    # Arrange
    created = projects.create(ProjectModel(name="acme"))
    time.sleep(1.1)  # git dates a commit to the whole second

    # Act
    updated = projects.update(ProjectModel(name="acme", description="2035 pathways"))

    # Assert
    assert updated.created_at == created.created_at
    assert updated.updated_at > created.updated_at
    assert updated.project.description == "2035 pathways"


def test_get_reads_back_the_record_create_answered(projects: ProjectWarehouse) -> None:
    # Arrange
    created = projects.create(ProjectModel(name="acme", description="2030 pathways"))

    # Act
    found = projects.get("acme")

    # Assert
    assert found.project == created.project
    assert found.created_at == created.created_at


def test_get_of_an_absent_name_raises(projects: ProjectWarehouse) -> None:
    # Act / Assert
    with pytest.raises(ProjectNotFoundError):
        projects.get("ghost")


def test_list_answers_records_sorted_by_name(projects: ProjectWarehouse) -> None:
    # Arrange
    zeta = projects.create(ProjectModel(name="zeta"))
    alpha = projects.create(ProjectModel(name="alpha"))

    # Act
    found = [record for record in projects.list() if record.project.name]

    # Assert
    assert [record.project.name for record in found] == ["alpha", "zeta"]
    assert [record.created_at for record in found] == [alpha.created_at, zeta.created_at]


def test_an_untouched_warehouse_lists_no_project(projects: ProjectWarehouse) -> None:
    # Act
    found = projects.list()

    # Assert
    assert found == []


def test_list_and_get_leave_an_absent_unassigned_project_absent(
    projects: ProjectWarehouse,
) -> None:
    # Arrange
    projects.list()

    # Act / Assert
    with pytest.raises(ProjectNotFoundError):
        projects.get("")
    assert not projects.exists("")


class TestOpeningAgain:
    def test_an_empty_unassigned_project_is_removed(
        self, projects: ProjectWarehouse, open_projects_again: Callable[[], ProjectWarehouse]
    ) -> None:
        # Arrange
        projects.create(ProjectModel(name=""))

        # Act
        reopened = open_projects_again()

        # Assert
        assert not reopened.exists("")
        assert not projects.exists("")

    def test_an_unassigned_project_holding_a_network_is_kept_with_it(
        self,
        projects: ProjectWarehouse,
        networks: NetworkWarehouse,
        open_projects_again: Callable[[], ProjectWarehouse],
    ) -> None:
        # Arrange
        projects.create(ProjectModel(name="", description="old work"))
        networks.add(_short_network("", "baseline"), "create network")

        # Act
        reopened = open_projects_again()

        # Assert
        assert reopened.get("").project.description == "old work"
        assert [record.key for record in reopened.list_network_records("")] == [
            NetworkKey(project="", name="baseline")
        ]

    def test_an_unassigned_project_emptied_by_deleting_its_networks_is_removed(
        self,
        projects: ProjectWarehouse,
        networks: NetworkWarehouse,
        open_projects_again: Callable[[], ProjectWarehouse],
    ) -> None:
        # Arrange
        projects.create(ProjectModel(name=""))
        networks.add(_short_network("", "baseline"), "create network")
        networks.delete(NetworkKey(project="", name="baseline"))

        # Act
        reopened = open_projects_again()

        # Assert
        assert not reopened.exists("")

    def test_an_empty_project_with_a_name_is_kept(
        self, projects: ProjectWarehouse, open_projects_again: Callable[[], ProjectWarehouse]
    ) -> None:
        # Arrange
        projects.create(ProjectModel(name="acme"))

        # Act
        reopened = open_projects_again()

        # Assert
        assert reopened.exists("acme")


def _short_network(project: str, name: str) -> NetworkModel:
    return NetworkModel(project_name=project, name=name, framework_name="pypsa")


def test_the_unassigned_project_is_listed_first_once_it_exists(projects: ProjectWarehouse) -> None:
    # Arrange
    projects.create(ProjectModel(name="acme"))
    projects.create(ProjectModel(name=""))

    # Act
    found = projects.list()

    # Assert
    assert [record.project.name for record in found] == ["", "acme"]


def test_the_listed_unassigned_project_is_the_record_get_answers(
    projects: ProjectWarehouse,
) -> None:
    # Arrange
    projects.create(ProjectModel(name=""))
    listed = projects.list()

    # Act
    found = projects.get("")

    # Assert
    assert listed == [found]


def test_the_unassigned_project_takes_a_description(projects: ProjectWarehouse) -> None:
    # Arrange
    projects.create(ProjectModel(name=""))

    # Act
    updated = projects.update(ProjectModel(name="", description="old work"))

    # Assert
    assert updated.project.description == "old work"
    assert projects.get("").project.description == "old work"


def test_create_of_the_unassigned_project_refuses_only_one_that_exists(
    projects: ProjectWarehouse,
) -> None:
    # Arrange
    projects.create(ProjectModel(name=""))

    # Act / Assert
    with pytest.raises(ProjectAlreadyExistsError):
        projects.create(ProjectModel(name=""))


def test_the_unassigned_project_can_be_deleted_when_it_holds_no_networks(
    projects: ProjectWarehouse,
) -> None:
    # Arrange
    projects.create(ProjectModel(name=""))

    # Act
    projects.delete("")

    # Assert
    assert not projects.exists("")


def _long_values(offset: float = 0.0) -> tuple[float, ...]:
    return tuple(float(index) + offset for index in range(DEFAULT_MAX_INLINE_SERIES_LENGTH + 1))


def _network(project: str, name: str, values: tuple[float, ...] | None = None) -> NetworkModel:
    """Its series is long enough to go to a partition."""
    held = values if values is not None else _long_values()
    network = NetworkModel(project_name=project, name=name, framework_name="pypsa")
    network.timesteps = tuple(f"t{index}" for index in range(len(held)))
    generator = ComponentModel(name="gas", component_type="Generator")
    network.add_or_replace(generator)
    generator.set_parameter(Parameter(attribute="p", values=held), check_capability=False)
    return network


def _read_series(networks: NetworkWarehouse, key: NetworkKey) -> tuple[float, ...]:
    held = networks.get_version(key).network.find_component(
        ComponentKey(name="gas", component_type="Generator")
    )
    assert held is not None
    return {parameter.attribute: tuple(parameter.values.tolist()) for parameter in held.parameters}[
        "p"
    ]


class _Stored(NamedTuple):
    projects: list[ProjectRecord]
    networks: list[NetworkKey]


def _read_everything(projects: ProjectWarehouse, networks: NetworkWarehouse) -> _Stored:
    return _Stored(projects.list(), networks.list())


@pytest.fixture()
def acme(projects: ProjectWarehouse, networks: NetworkWarehouse) -> ProjectRecord:
    projects.create(ProjectModel(name="acme", description="2030 pathways"))
    networks.add(_network("acme", "baseline"), "create network")
    networks.add(_network("acme", "peak", _long_values(100.0)), "create network")
    return projects.get("acme")


def test_a_new_project_counts_no_networks(projects: ProjectWarehouse) -> None:
    # Act
    record = projects.create(ProjectModel(name="acme"))

    # Assert
    assert record.network_count == 0
    assert record.last_updated_at == record.updated_at


def test_get_counts_the_networks_and_dates_the_newest(
    projects: ProjectWarehouse, networks: NetworkWarehouse
) -> None:
    # Arrange
    projects.create(ProjectModel(name="acme"))
    networks.add(_network("acme", "first"), "create network")
    time.sleep(1.1)  # git dates a commit to the whole second
    networks.add(_network("acme", "second"), "create network")

    # Act
    found = projects.get("acme")

    # Assert
    assert found.network_count == 2
    assert (
        found.last_updated_at
        == networks.get_record(NetworkKey(project="acme", name="second")).version.created_at
    )


def test_a_project_updated_after_its_networks_dates_itself(
    projects: ProjectWarehouse, networks: NetworkWarehouse
) -> None:
    # Arrange
    projects.create(ProjectModel(name="acme"))
    networks.add(_network("acme", "baseline"), "create network")
    time.sleep(1.1)  # git dates a commit to the whole second

    # Act
    updated = projects.update(ProjectModel(name="acme", description="2035 pathways"))

    # Assert
    assert updated.last_updated_at == updated.updated_at
    assert projects.get("acme").last_updated_at == updated.updated_at


def test_list_counts_each_project_apart(
    projects: ProjectWarehouse, networks: NetworkWarehouse
) -> None:
    # Arrange
    for name in ("acme", "quiet", "zenith"):
        projects.create(ProjectModel(name=name))
    networks.add(_network("acme", "baseline"), "create network")
    networks.add(_network("acme", "peak"), "create network")
    networks.add(_network("zenith", "baseline"), "create network")

    # Act
    counts = {record.project.name: record.network_count for record in projects.list()}

    # Assert
    assert counts == {
        "acme": 2,
        "quiet": 0,
        "zenith": 1,
    }


def test_rename_answers_the_counts_of_the_moved_networks(
    projects: ProjectWarehouse, acme: ProjectRecord
) -> None:
    # Act
    renamed = projects.rename("acme", "zenith")

    # Assert
    assert renamed.network_count == 2


def test_update_answers_the_counts(projects: ProjectWarehouse, acme: ProjectRecord) -> None:
    # Act
    updated = projects.update(ProjectModel(name="acme", description="2035 pathways"))

    # Assert
    assert updated.network_count == 2
    assert updated.last_updated_at >= updated.updated_at


class TestRename:
    def test_the_record_keeps_its_description_and_created_at_and_moves_updated_at(
        self, projects: ProjectWarehouse, acme: ProjectRecord
    ) -> None:
        # Arrange
        time.sleep(1.1)  # git dates a commit to the whole second

        # Act
        renamed = projects.rename("acme", "zenith")

        # Assert
        assert renamed.project == ProjectModel(name="zenith", description="2030 pathways")
        assert renamed.created_at == acme.created_at
        assert renamed.updated_at > acme.updated_at

    def test_the_new_name_reads_back_the_record_rename_answered(
        self, projects: ProjectWarehouse, acme: ProjectRecord
    ) -> None:
        # Arrange
        renamed = projects.rename("acme", "zenith")

        # Act
        found = projects.get("zenith")

        # Assert
        assert found == renamed

    def test_the_old_name_is_gone(
        self,
        projects: ProjectWarehouse,
        acme: ProjectRecord,
    ) -> None:
        # Act
        projects.rename("acme", "zenith")

        # Assert
        assert not projects.exists("acme")
        with pytest.raises(ProjectNotFoundError):
            projects.get("acme")
        assert [record.project.name for record in projects.list()] == ["zenith"]

    def test_every_network_moves_with_its_project(
        self, projects: ProjectWarehouse, networks: NetworkWarehouse, acme: ProjectRecord
    ) -> None:
        # Act
        projects.rename("acme", "zenith")

        # Assert
        assert [record.key for record in projects.list_network_records("zenith")] == [
            NetworkKey(project="zenith", name="baseline"),
            NetworkKey(project="zenith", name="peak"),
        ]
        assert networks.list("acme") == []

    @pytest.mark.usefixtures("needs_series")
    def test_every_network_keeps_its_numbers(
        self, projects: ProjectWarehouse, networks: NetworkWarehouse, acme: ProjectRecord
    ) -> None:
        # Act
        projects.rename("acme", "zenith")

        # Assert
        assert _read_series(networks, NetworkKey(project="zenith", name="baseline")) == (
            _long_values()
        )
        assert _read_series(networks, NetworkKey(project="zenith", name="peak")) == (
            _long_values(100.0)
        )

    def test_every_earlier_version_reads_back_under_the_new_key(
        self,
        projects: ProjectWarehouse,
        networks: NetworkWarehouse,
        acme: ProjectRecord,
        records_a_rename_version: bool,
    ) -> None:
        # Arrange
        before = networks.list_versions(NetworkKey(project="acme", name="baseline"))
        moved = NetworkKey(project="zenith", name="baseline")

        # Act
        projects.rename("acme", "zenith")

        # Assert
        after = networks.list_versions(moved)
        assert [each.version_id for each in after[: len(before)]] == [
            each.version_id for each in before
        ]
        if records_a_rename_version:
            assert [each.title for each in after[len(before) :]] == ["Rename project"]
        else:
            assert len(after) == len(before)
        earliest = before[0].version_id
        assert networks.get_version(moved, version_id=earliest).network.network_key == moved
        assert networks.get_record(moved, version_id=earliest).key == moved

    def test_a_description_given_is_written_with_the_new_name(
        self, projects: ProjectWarehouse, acme: ProjectRecord
    ) -> None:
        # Act
        renamed = projects.rename("acme", "zenith", description="2035 pathways")

        # Assert
        assert renamed.project == ProjectModel(name="zenith", description="2035 pathways")
        assert projects.get("zenith").project.description == "2035 pathways"

    def test_the_current_name_with_a_description_updates_the_description(
        self, projects: ProjectWarehouse, acme: ProjectRecord
    ) -> None:
        # Act
        renamed = projects.rename("acme", "acme", description="2035 pathways")

        # Assert
        assert renamed.project == ProjectModel(name="acme", description="2035 pathways")
        assert renamed.created_at == acme.created_at

    def test_the_current_name_and_description_write_nothing(
        self, projects: ProjectWarehouse, acme: ProjectRecord
    ) -> None:
        # Act
        renamed = projects.rename("acme", "acme", description="2030 pathways")

        # Assert
        assert renamed == acme
        assert projects.get("acme") == acme

    def test_the_current_name_alone_writes_nothing(
        self, projects: ProjectWarehouse, acme: ProjectRecord
    ) -> None:
        # Act
        renamed = projects.rename("acme", "acme")

        # Assert
        assert renamed == acme
        assert projects.get("acme") == acme

    def test_a_renamed_project_takes_new_networks_under_its_new_name(
        self, projects: ProjectWarehouse, networks: NetworkWarehouse, acme: ProjectRecord
    ) -> None:
        # Arrange
        projects.rename("acme", "zenith")

        # Act
        networks.add(_network("zenith", "fresh"), "create network")

        # Assert
        assert networks.exists(NetworkKey(project="zenith", name="fresh"))

    def test_the_old_name_can_be_created_again_and_starts_empty(
        self, projects: ProjectWarehouse, acme: ProjectRecord
    ) -> None:
        # Arrange
        projects.rename("acme", "zenith")

        # Act
        projects.create(ProjectModel(name="acme"))

        # Assert
        assert projects.list_network_records("acme") == []
        assert len(projects.list_network_records("zenith")) == 2


class TestARefusedRenameMovesNothing:
    def test_an_absent_project(
        self, projects: ProjectWarehouse, networks: NetworkWarehouse, acme: ProjectRecord
    ) -> None:
        # Arrange
        before = _read_everything(projects, networks)

        # Act
        with pytest.raises(ProjectNotFoundError):
            projects.rename("ghost", "zenith")

        # Assert
        assert _read_everything(projects, networks) == before

    @pytest.mark.parametrize("new", ["_unassigned", "a/b", "ghost"])
    def test_an_absent_project_is_named_before_the_new_name_is_checked(
        self, projects: ProjectWarehouse, networks: NetworkWarehouse, acme: ProjectRecord, new: str
    ) -> None:
        # Arrange
        before = _read_everything(projects, networks)

        # Act
        with pytest.raises(ProjectNotFoundError):
            projects.rename("ghost", new)

        # Assert
        assert _read_everything(projects, networks) == before

    def test_a_name_already_taken(
        self, projects: ProjectWarehouse, networks: NetworkWarehouse, acme: ProjectRecord
    ) -> None:
        # Arrange
        projects.create(ProjectModel(name="zenith"))
        before = _read_everything(projects, networks)

        # Act
        with pytest.raises(ProjectAlreadyExistsError):
            projects.rename("acme", "zenith")

        # Assert
        assert _read_everything(projects, networks) == before

    def test_the_unassigned_project_is_renamed_with_its_networks(
        self, projects: ProjectWarehouse, networks: NetworkWarehouse
    ) -> None:
        # Arrange
        projects.create(ProjectModel(name=""))
        networks.add(_network("", "baseline"), "create network")

        # Act
        renamed = projects.rename("", "Legacy")

        # Assert
        assert renamed.project.name == "Legacy"
        assert networks.list("Legacy") == [NetworkKey(project="Legacy", name="baseline")]
        assert networks.list("") == []

    def test_a_project_is_not_renamed_to_the_empty_name(
        self,
        projects: ProjectWarehouse,
        networks: NetworkWarehouse,
        acme: ProjectRecord,
    ) -> None:
        # Arrange
        before = _read_everything(projects, networks)

        # Act
        with pytest.raises(ValueError):
            projects.rename("acme", "")

        # Assert
        assert _read_everything(projects, networks) == before

    @pytest.mark.parametrize("new", ["_unassigned", "a/b", " zenith", "zenith "])
    def test_a_name_no_project_may_carry(
        self,
        projects: ProjectWarehouse,
        networks: NetworkWarehouse,
        acme: ProjectRecord,
        new: str,
    ) -> None:
        # Arrange
        before = _read_everything(projects, networks)

        # Act
        with pytest.raises(ValueError):
            projects.rename("acme", new)

        # Assert
        assert _read_everything(projects, networks) == before

    @pytest.mark.parametrize("new", ["acme", "zenith"])
    def test_a_description_holding_the_nul_character(
        self,
        projects: ProjectWarehouse,
        networks: NetworkWarehouse,
        acme: ProjectRecord,
        new: str,
    ) -> None:
        # Arrange
        before = _read_everything(projects, networks)

        # Act
        with pytest.raises(NulCharacterError):
            projects.rename("acme", new, description="2030\x00pathways")

        # Assert
        assert _read_everything(projects, networks) == before


class TestDeleteWithItsNetworks:
    def test_without_cascade_a_project_holding_networks_is_refused_and_keeps_them(
        self, projects: ProjectWarehouse, networks: NetworkWarehouse, acme: ProjectRecord
    ) -> None:
        # Arrange
        before = _read_everything(projects, networks)

        # Act
        with pytest.raises(ProjectHasNetworksError):
            projects.delete("acme", cascade=False)

        # Assert
        assert _read_everything(projects, networks) == before

    def test_the_project_and_every_network_are_gone(
        self, projects: ProjectWarehouse, networks: NetworkWarehouse, acme: ProjectRecord
    ) -> None:
        # Act
        projects.delete("acme", cascade=True)

        # Assert
        assert not projects.exists("acme")
        assert networks.list("acme") == []
        assert not networks.exists(BASELINE)
        with pytest.raises(NetworkNotFoundError):
            networks.get_version(NetworkKey(project="acme", name="peak"))

    @pytest.mark.usefixtures("needs_series")
    def test_another_projects_networks_are_kept(
        self,
        projects: ProjectWarehouse,
        networks: NetworkWarehouse,
        acme: ProjectRecord,
    ) -> None:
        # Arrange
        projects.create(ProjectModel(name="other"))
        networks.add(_network("other", "baseline", _long_values(7.0)), "create network")

        # Act
        projects.delete("acme", cascade=True)

        # Assert
        assert [record.project.name for record in projects.list()] == ["other"]
        assert _read_series(networks, NetworkKey(project="other", name="baseline")) == (
            _long_values(7.0)
        )

    def test_a_project_holding_no_networks_is_deleted(self, projects: ProjectWarehouse) -> None:
        # Arrange
        projects.create(ProjectModel(name="acme"))

        # Act
        projects.delete("acme", cascade=True)

        # Assert
        assert not projects.exists("acme")

    def test_an_absent_project_raises(self, projects: ProjectWarehouse) -> None:
        # Act / Assert
        with pytest.raises(ProjectNotFoundError):
            projects.delete("ghost", cascade=True)

    def test_the_unassigned_project_is_deleted_with_its_networks(
        self, projects: ProjectWarehouse, networks: NetworkWarehouse
    ) -> None:
        # Arrange
        projects.create(ProjectModel(name=""))
        networks.add(_network("", "baseline"), "create network")

        # Act
        projects.delete("", cascade=True)

        # Assert
        assert networks.list("") == []

    @pytest.mark.usefixtures("needs_series")
    def test_the_name_can_be_created_again_and_starts_empty(
        self, projects: ProjectWarehouse, networks: NetworkWarehouse, acme: ProjectRecord
    ) -> None:
        # Arrange
        projects.delete("acme", cascade=True)
        projects.create(ProjectModel(name="acme"))

        # Act
        networks.add(_network("acme", "baseline", _long_values(3.0)), "create network")

        # Assert
        assert [record.key for record in projects.list_network_records("acme")] == [BASELINE]
        assert _read_series(networks, BASELINE) == _long_values(3.0)
        assert len(networks.list_versions(BASELINE)) == 1


def _now() -> datetime:
    return datetime.now(UTC)


class TestFindRenamedProject:
    def test_a_name_never_renamed_answers_none(
        self, projects: ProjectWarehouse, acme: ProjectRecord
    ) -> None:
        # Act
        found = projects.find_renamed_project("acme", as_of=acme.created_at)

        # Assert
        assert found is None

    def test_a_run_before_the_rename_answers_the_new_name(
        self, projects: ProjectWarehouse, acme: ProjectRecord
    ) -> None:
        # Arrange
        solved_at = _now()
        projects.rename("acme", "zenith")

        # Act
        found = projects.find_renamed_project("acme", as_of=solved_at)

        # Assert
        assert found == "zenith"

    def test_a_run_after_the_rename_answers_none(
        self, projects: ProjectWarehouse, acme: ProjectRecord
    ) -> None:
        # Arrange
        projects.rename("acme", "zenith")
        solved_at = _now()

        # Act
        found = projects.find_renamed_project("acme", as_of=solved_at)

        # Assert
        assert found is None

    def test_chained_renames_answer_the_last_name(
        self, projects: ProjectWarehouse, acme: ProjectRecord
    ) -> None:
        # Arrange
        solved_at = _now()
        projects.rename("acme", "zenith")
        projects.rename("zenith", "apex")

        # Act
        found = projects.find_renamed_project("acme", as_of=solved_at)

        # Assert
        assert found == "apex"

    def test_a_run_between_two_renames_follows_only_the_later_one(
        self, projects: ProjectWarehouse, acme: ProjectRecord
    ) -> None:
        # Arrange
        projects.rename("acme", "zenith")
        solved_at = _now()
        projects.rename("zenith", "apex")

        # Act
        found = projects.find_renamed_project("zenith", as_of=solved_at)

        # Assert
        assert found == "apex"

    def test_a_rename_and_its_reverse_answer_the_first_name(
        self, projects: ProjectWarehouse, acme: ProjectRecord
    ) -> None:
        # Arrange
        solved_at = _now()
        projects.rename("acme", "zenith")
        projects.rename("zenith", "acme")

        # Act
        found = projects.find_renamed_project("acme", as_of=solved_at)

        # Assert
        assert found == "acme"

    def test_a_reused_name_sends_old_runs_to_the_renamed_project(
        self, projects: ProjectWarehouse, acme: ProjectRecord
    ) -> None:
        # Arrange
        solved_at = _now()
        projects.rename("acme", "zenith")
        projects.create(ProjectModel(name="acme"))

        # Act
        found = projects.find_renamed_project("acme", as_of=solved_at)

        # Assert
        assert found == "zenith"

    def test_a_reused_name_keeps_new_runs_on_the_new_project(
        self, projects: ProjectWarehouse, acme: ProjectRecord
    ) -> None:
        # Arrange
        projects.rename("acme", "zenith")
        projects.create(ProjectModel(name="acme"))
        solved_at = _now()

        # Act
        found = projects.find_renamed_project("acme", as_of=solved_at)

        # Assert
        assert found is None


class _APausedWrite(NamedTuple):
    entered: threading.Event
    release: threading.Event


@contextmanager
def _the_first_write_paused(
    monkeypatch: pytest.MonkeyPatch, method: str = "write_text"
) -> Iterator[_APausedWrite]:
    """Pause the first call of ``Path.<method>``, or the first SQL write: every file record
    write reaches ``write_text`` under its lock, every file record delete ``unlink``, and
    every SQL write holds its row locks once its statement has run. Only the first, so the
    other thread is not paused; released on exit, so a failed assertion leaves nothing
    waiting."""
    paused = _APausedWrite(threading.Event(), threading.Event())
    real = getattr(Path, method)
    real_execute = AsyncConnection.execute

    def pausing(self: Path, *args: Any, **kwargs: Any) -> Any:
        if not paused.entered.is_set():
            paused.entered.set()
            paused.release.wait(timeout=_HELD_SECONDS)
        return real(self, *args, **kwargs)

    async def pausing_after_a_write(
        self: AsyncConnection, statement: Any, *args: Any, **kwargs: Any
    ) -> Any:
        result = await real_execute(self, statement, *args, **kwargs)
        if getattr(statement, "is_dml", False) and not paused.entered.is_set():
            paused.entered.set()
            # Off the event loop, which the other thread's call needs.
            await asyncio.to_thread(paused.release.wait, _HELD_SECONDS)
        return result

    monkeypatch.setattr(Path, method, pausing)
    monkeypatch.setattr(AsyncConnection, "execute", pausing_after_a_write)
    try:
        yield paused
    finally:
        paused.release.set()


def _wait_for_the_pause(paused: _APausedWrite, pausing: Future[Any]) -> None:
    """A call that fails before the pause raises its own error here, not a timeout."""
    while not paused.entered.wait(timeout=0.05):
        if pausing.done():
            pausing.result()
            raise AssertionError("the call finished without reaching the pause")


BASELINE = NetworkKey(project="acme", name="baseline")
RENAMED_BASELINE = NetworkKey(project="zenith", name="baseline")
RENAMED_PEAK = NetworkKey(project="zenith", name="peak")


def _edited() -> NetworkModel:
    """The description marks the edit, so a backend holding no series can show it too."""
    edited = _network("acme", "baseline", _long_values(1000.0))
    edited.description = "edited"
    return edited


class TestTheRenameHoldsEveryNetworkLock:
    def test_a_save_during_a_rename_waits_then_finds_the_network_gone(
        self,
        monkeypatch: pytest.MonkeyPatch,
        projects: ProjectWarehouse,
        networks: NetworkWarehouse,
        acme: ProjectRecord,
    ) -> None:
        # Arrange
        edited = _edited()

        # Act
        with (
            _the_first_write_paused(monkeypatch) as paused,
            ThreadPoolExecutor(max_workers=2) as pool,
        ):
            renaming = pool.submit(projects.rename, "acme", "zenith")
            _wait_for_the_pause(paused, renaming)
            saving = pool.submit(networks.update, BASELINE, edited, "edit")
            waited = not wait([saving], timeout=_BLOCKED_SECONDS).done
            paused.release.set()
            renaming.result(timeout=_HELD_SECONDS)

            # Assert
            assert waited, "the save proceeded while the rename held its network"
            with pytest.raises(NetworkNotFoundError):
                saving.result(timeout=_HELD_SECONDS)
        assert networks.get_record(RENAMED_BASELINE).description == ""

    def test_a_rename_waits_for_a_save_holding_a_network(
        self,
        monkeypatch: pytest.MonkeyPatch,
        projects: ProjectWarehouse,
        networks: NetworkWarehouse,
        acme: ProjectRecord,
    ) -> None:
        # Arrange
        edited = _edited()

        # Act
        with (
            _the_first_write_paused(monkeypatch) as paused,
            ThreadPoolExecutor(max_workers=2) as pool,
        ):
            saving = pool.submit(networks.update, BASELINE, edited, "edit")
            _wait_for_the_pause(paused, saving)
            renaming = pool.submit(projects.rename, "acme", "zenith")
            waited = not wait([renaming], timeout=_BLOCKED_SECONDS).done
            paused.release.set()
            saving.result(timeout=_HELD_SECONDS)
            renaming.result(timeout=_HELD_SECONDS)

        # Assert
        assert waited, "the rename proceeded while a save held one of its networks"
        assert networks.get_record(RENAMED_BASELINE).description == "edited"


def test_a_network_added_during_a_cascade_waits_then_finds_the_project_gone(
    monkeypatch: pytest.MonkeyPatch,
    projects: ProjectWarehouse,
    networks: NetworkWarehouse,
    acme: ProjectRecord,
) -> None:
    # Act
    with (
        _the_first_write_paused(monkeypatch, "unlink") as paused,
        ThreadPoolExecutor(max_workers=2) as pool,
    ):
        deleting = pool.submit(projects.delete, "acme", cascade=True)
        _wait_for_the_pause(paused, deleting)
        adding = pool.submit(networks.add, _network("acme", "late"), "create network")
        waited = not wait([adding], timeout=_BLOCKED_SECONDS).done
        paused.release.set()
        deleting.result(timeout=_HELD_SECONDS)

        # Assert
        assert waited, "the add proceeded while the cascade held the project"
        with pytest.raises(ProjectNotFoundError):
            adding.result(timeout=_HELD_SECONDS)
    assert networks.list() == []


def test_a_network_deleted_as_a_cascade_starts_is_not_an_error(
    monkeypatch: pytest.MonkeyPatch,
    projects: ProjectWarehouse,
    networks: NetworkWarehouse,
    acme: ProjectRecord,
) -> None:
    # Act
    with (
        _the_first_write_paused(monkeypatch, "unlink") as paused,
        ThreadPoolExecutor(max_workers=2) as pool,
    ):
        deleting_the_network = pool.submit(networks.delete, BASELINE)
        _wait_for_the_pause(paused, deleting_the_network)
        cascading = pool.submit(projects.delete, "acme", cascade=True)
        wait([cascading], timeout=_BLOCKED_SECONDS)
        paused.release.set()
        deleting_the_network.result(timeout=_HELD_SECONDS)
        cascading.result(timeout=_HELD_SECONDS)

    # Assert
    assert not projects.exists("acme")
    assert networks.list() == []


def test_a_network_deleted_while_a_cascade_runs_is_not_an_error(
    monkeypatch: pytest.MonkeyPatch,
    projects: ProjectWarehouse,
    networks: NetworkWarehouse,
    acme: ProjectRecord,
) -> None:
    # Arrange
    peak = NetworkKey(project="acme", name="peak")

    # Act
    with (
        _the_first_write_paused(monkeypatch, "unlink") as paused,
        ThreadPoolExecutor(max_workers=2) as pool,
    ):
        cascading = pool.submit(projects.delete, "acme", cascade=True)
        _wait_for_the_pause(paused, cascading)
        deleting_the_network = pool.submit(networks.delete, peak)
        wait([deleting_the_network], timeout=_BLOCKED_SECONDS)
        paused.release.set()
        cascading.result(timeout=_HELD_SECONDS)
        with suppress(NetworkNotFoundError):
            deleting_the_network.result(timeout=_HELD_SECONDS)

    # Assert
    assert not projects.exists("acme")
    assert networks.list() == []


def test_a_network_added_during_a_rename_waits_then_finds_the_project_gone(
    monkeypatch: pytest.MonkeyPatch,
    projects: ProjectWarehouse,
    networks: NetworkWarehouse,
    acme: ProjectRecord,
) -> None:
    # Act
    with (
        _the_first_write_paused(monkeypatch) as paused,
        ThreadPoolExecutor(max_workers=2) as pool,
    ):
        renaming = pool.submit(projects.rename, "acme", "zenith")
        _wait_for_the_pause(paused, renaming)
        adding = pool.submit(networks.add, _network("acme", "late"), "create network")
        waited = not wait([adding], timeout=_BLOCKED_SECONDS).done
        paused.release.set()
        renaming.result(timeout=_HELD_SECONDS)

        # Assert
        assert waited, "the add proceeded while the rename held the project"
        with pytest.raises(ProjectNotFoundError):
            adding.result(timeout=_HELD_SECONDS)
    assert networks.list("zenith") == [RENAMED_BASELINE, RENAMED_PEAK]


def test_list_network_records_leaves_out_an_unreadable_network(
    projects: ProjectWarehouse,
    networks: NetworkWarehouse,
    corrupt_a_network: Callable[[NetworkKey], None],
) -> None:
    # Arrange
    projects.create(ProjectModel(name="acme"))
    networks.add(_network("acme", "baseline"), "create network")
    networks.add(_network("acme", "central"), "create network")
    corrupt_a_network(NetworkKey("acme", "baseline"))

    # Act
    found = projects.list_network_records("acme")

    # Assert
    assert [record.key for record in found] == [NetworkKey("acme", "central")]


def test_project_count_leaves_out_an_unreadable_network(
    projects: ProjectWarehouse,
    networks: NetworkWarehouse,
    corrupt_a_network: Callable[[NetworkKey], None],
    update_index: Callable[[], None],
) -> None:
    # Arrange
    projects.create(ProjectModel(name="acme"))
    networks.add(_network("acme", "baseline"), "create network")
    networks.add(_network("acme", "central"), "create network")
    corrupt_a_network(NetworkKey("acme", "baseline"))
    update_index()

    # Act
    found = projects.get("acme")

    # Assert
    assert found.network_count == 1


@pytest.mark.parametrize(
    "document",
    [
        pytest.param(None, id="null-network"),
        pytest.param(
            {
                "project_name": "acme",
                "name": "baseline",
                "framework_name": "pypsa",
                "components": [1],
            },
            id="number-component",
        ),
    ],
)
def test_project_count_leaves_out_a_malformed_network(
    projects: ProjectWarehouse,
    networks: NetworkWarehouse,
    overwrite_a_network_document: Callable[[NetworkKey, Any], None],
    update_index: Callable[[], None],
    document: Any,
) -> None:
    # Arrange
    projects.create(ProjectModel(name="acme"))
    networks.add(_network("acme", "baseline"), "create network")
    networks.add(_network("acme", "central"), "create network")
    overwrite_a_network_document(NetworkKey("acme", "baseline"), document)
    update_index()

    # Act
    found = projects.get("acme")

    # Assert
    assert found.network_count == 1
