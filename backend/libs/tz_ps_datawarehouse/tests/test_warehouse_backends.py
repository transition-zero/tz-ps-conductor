from __future__ import annotations

import logging
from collections.abc import Callable, Iterator
from dataclasses import dataclass, replace
from importlib.metadata import entry_points
from pathlib import Path

import pytest
from pydantic import ValidationError
from tz_ps_datawarehouse import (
    WAREHOUSE_ENTRY_POINT_GROUP,
    DuplicateWarehouseKindError,
    LogCap,
    Persistence,
    StorageConfig,
    WarehouseBackend,
    WarehouseKind,
    build_persistence,
    build_warehouse,
)
from tz_ps_datawarehouse import backends as backends_module
from tz_ps_datawarehouse.adapters.outbound.git_document_store.backends import (
    GitBackend,
    NonVersionedBackend,
)
from tz_ps_datawarehouse.adapters.outbound.postgresql.backend import PostgresqlBackend
from tz_ps_datawarehouse.backends import get_backend, list_backends
from tz_ps_models import ProjectModel
from tz_ps_ports import ScheduledJob

ELSEWHERE = "ELSEWHERE"

SHIPPED_BACKENDS: list[WarehouseBackend] = [
    GitBackend(),
    NonVersionedBackend(),
    PostgresqlBackend(),
]
"""mypy checks here that each backend this package ships keeps the protocol."""


class ElsewhereJobs:
    def list_scheduled_jobs(self) -> list[ScheduledJob]:
        return [ScheduledJob("tidy-elsewhere", "0 0 * * * *")]

    def run_scheduled_job(self, name: str) -> bool:
        return False


class ElsewhereBackend(NonVersionedBackend):
    """A kind another package could announce: JSON files, with a job of its own."""

    kind = ELSEWHERE
    storage_keys = frozenset({"git_path"})

    def build_persistence(self, storage: StorageConfig, log_cap: LogCap) -> Persistence:
        return replace(super().build_persistence(storage, log_cap), scheduled_jobs=ElsewhereJobs())


@dataclass(frozen=True)
class AnnouncedEntryPoint:
    name: str
    value: str
    load: Callable[[], object]


def _announce(name: str, backend: type[WarehouseBackend]) -> AnnouncedEntryPoint:
    return AnnouncedEntryPoint(name=name, value=f"tests:{name}", load=lambda: backend)


def _announce_a_broken_one(name: str) -> AnnouncedEntryPoint:
    return AnnouncedEntryPoint(name=name, value=f"tests:{name}", load=_refuse_to_load)


def _refuse_to_load() -> object:
    raise ImportError("a driver this install lacks")


@pytest.fixture()
def announce(monkeypatch: pytest.MonkeyPatch) -> Iterator[Callable[..., None]]:
    """Adds entry points beside the ones this package installs, and rediscovers."""

    def add(*announced: AnnouncedEntryPoint) -> None:
        installed = list(entry_points(group=WAREHOUSE_ENTRY_POINT_GROUP))
        monkeypatch.setattr(backends_module, "entry_points", lambda group: [*installed, *announced])
        backends_module.discover_backends.cache_clear()

    yield add
    backends_module.discover_backends.cache_clear()


def test_each_kind_this_package_ships_is_found_under_the_kind_it_declares() -> None:
    # Act
    kinds = {backend.kind for backend in list_backends()}

    # Assert
    assert set(WarehouseKind) <= kinds
    assert all(get_backend(kind).kind == kind for kind in WarehouseKind)


def test_a_kind_no_installed_warehouse_declares_is_refused_naming_the_installed_ones() -> None:
    with pytest.raises(ValidationError, match="the installed kinds are GIT, NON_VERSIONED"):
        StorageConfig(warehouse_kind="NOWHERE")


def test_a_kind_another_package_announces_is_chosen_by_the_config(
    announce: Callable[..., None], tmp_path: Path
) -> None:
    # Arrange
    announce(_announce(ELSEWHERE, ElsewhereBackend))
    storage = StorageConfig(warehouse_kind=ELSEWHERE, root_path=str(tmp_path))

    # Act
    warehouse = build_warehouse(storage)
    warehouse.projects.create(ProjectModel(name="acme"))

    # Assert
    assert warehouse.projects.exists("acme")


def test_the_scheduled_jobs_of_an_announced_kind_reach_its_persistence(
    announce: Callable[..., None], tmp_path: Path
) -> None:
    # Arrange
    announce(_announce(ELSEWHERE, ElsewhereBackend))

    # Act
    persistence = build_persistence(
        StorageConfig(warehouse_kind=ELSEWHERE, root_path=str(tmp_path))
    )

    # Assert
    try:
        assert persistence.scheduled_jobs is not None
        assert [job.name for job in persistence.scheduled_jobs.list_scheduled_jobs()] == [
            "tidy-elsewhere"
        ]
    finally:
        persistence.stop()


def test_a_kind_two_packages_declare_is_refused_naming_both(
    announce: Callable[..., None],
) -> None:
    # Arrange
    announce(_announce("FIRST", ElsewhereBackend), _announce("SECOND", ElsewhereBackend))

    # Act / Assert
    with pytest.raises(DuplicateWarehouseKindError, match="tests:FIRST, tests:SECOND"):
        get_backend(WarehouseKind.GIT)


def test_a_kind_that_fails_to_load_is_left_out_and_logged(
    announce: Callable[..., None], caplog: pytest.LogCaptureFixture
) -> None:
    # Arrange
    announce(_announce_a_broken_one("BROKEN"))

    # Act
    with caplog.at_level(logging.ERROR, logger=backends_module.__name__):
        kinds = {backend.kind for backend in list_backends()}

    # Assert
    assert set(WarehouseKind) <= kinds
    assert "'BROKEN'" in caplog.text


def test_a_key_two_kinds_read_is_taken_by_both_and_refused_by_the_others(
    announce: Callable[..., None], tmp_path: Path
) -> None:
    # Arrange
    announce(_announce(ELSEWHERE, ElsewhereBackend))

    # Act
    accepted = StorageConfig(warehouse_kind=ELSEWHERE, git_path="/usr/bin/git")

    # Assert
    assert accepted.git_path == "/usr/bin/git"
    with pytest.raises(
        ValidationError, match="git_path is read only when warehouse_kind is GIT or ELSEWHERE"
    ):
        StorageConfig(warehouse_kind=WarehouseKind.NON_VERSIONED, git_path="/usr/bin/git")
