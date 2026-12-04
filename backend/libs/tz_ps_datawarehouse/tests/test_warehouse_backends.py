from __future__ import annotations

import logging
from collections.abc import Callable, Mapping, Sequence
from dataclasses import dataclass, replace
from pathlib import Path
from types import MappingProxyType

import pytest
from pydantic import ValidationError
from tz_ps_datawarehouse import (
    DuplicateWarehouseKindError,
    Persistence,
    StorageConfig,
    WarehouseBackend,
    WarehouseDependencies,
    WarehouseKind,
    WarehouseSettings,
    build_persistence,
    build_warehouse,
)
from tz_ps_datawarehouse import backends as backends_module
from tz_ps_datawarehouse.adapters.outbound.git_document_store import _git as git_module
from tz_ps_datawarehouse.adapters.outbound.git_document_store.backends import (
    GitBackend,
    NonVersionedBackend,
)
from tz_ps_datawarehouse.adapters.outbound.postgresql.backend import PostgresqlBackend
from tz_ps_datawarehouse.backends import get_backend, list_backends
from tz_ps_models import NetworkModel, ProjectModel
from tz_ps_ports import ScheduledJob
from tz_ps_testing.announced_entry_point import (
    AnnouncedEntryPoint,
    build_announced_entry_point,
)
from tz_ps_testing.warehouses import build_warehouse_dependencies

ELSEWHERE = "ELSEWHERE"

SHIPPED_BACKENDS: list[WarehouseBackend] = [
    GitBackend(),
    NonVersionedBackend(),
    PostgresqlBackend(),
]
"""mypy checks here that each backend this package ships keeps the protocol."""


class ElsewhereSettings(WarehouseSettings):
    tidy_cron: str = "0 0 * * * *"


@dataclass(frozen=True)
class ElsewhereJobs:
    tidy_cron: str

    def list_scheduled_jobs(self) -> list[ScheduledJob]:
        return [ScheduledJob("tidy-elsewhere", self.tidy_cron)]

    def run_scheduled_job(self, name: str) -> bool:
        return False


class ElsewhereBackend(NonVersionedBackend):
    """A kind another package could announce: JSON files, with a job of its own."""

    kind = ELSEWHERE
    settings_type: type[WarehouseSettings] = ElsewhereSettings

    def build_persistence(self, dependencies: WarehouseDependencies) -> Persistence:
        settings = dependencies.storage.get_warehouse_settings(ElsewhereSettings)
        jobs = ElsewhereJobs(settings.tidy_cron)
        return replace(super().build_persistence(dependencies), scheduled_jobs=jobs)


class SettingslessBackend:
    kind = "SETTINGSLESS"
    retired_keys: Mapping[str, str] = MappingProxyType({})


def _announce_a_broken_one(name: str) -> AnnouncedEntryPoint:
    return AnnouncedEntryPoint(name=name, value=f"tests:{name}", load=_refuse_to_load)


def _refuse_to_load() -> object:
    raise ImportError("a driver this install lacks")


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
    announce(build_announced_entry_point(ELSEWHERE, ElsewhereBackend))
    storage = StorageConfig(warehouse_kind=ELSEWHERE, root_path=str(tmp_path))

    # Act
    warehouse = build_warehouse(build_warehouse_dependencies(storage))
    warehouse.projects.create(ProjectModel(name="acme"))

    # Assert
    assert warehouse.projects.exists("acme")


def test_the_scheduled_jobs_of_an_announced_kind_reach_its_persistence(
    announce: Callable[..., None], tmp_path: Path
) -> None:
    # Arrange
    announce(build_announced_entry_point(ELSEWHERE, ElsewhereBackend))

    # Act
    persistence = build_persistence(
        build_warehouse_dependencies(
            StorageConfig(warehouse_kind=ELSEWHERE, root_path=str(tmp_path))
        )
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
    announce(
        build_announced_entry_point("FIRST", ElsewhereBackend),
        build_announced_entry_point("SECOND", ElsewhereBackend),
    )

    # Act / Assert
    with pytest.raises(DuplicateWarehouseKindError, match="tests:FIRST, tests:SECOND"):
        get_backend(ELSEWHERE)


def test_a_kind_two_packages_declare_is_a_validation_error_of_a_config_naming_it(
    announce: Callable[..., None], tmp_path: Path
) -> None:
    # Arrange
    announce(
        build_announced_entry_point("FIRST", ElsewhereBackend),
        build_announced_entry_point("SECOND", ElsewhereBackend),
    )

    # Act / Assert
    with pytest.raises(ValidationError, match="tests:FIRST, tests:SECOND"):
        StorageConfig(warehouse_kind=ELSEWHERE, root_path=str(tmp_path))


def test_a_kind_two_packages_declare_leaves_a_config_naming_another_kind_alone(
    announce: Callable[..., None], tmp_path: Path
) -> None:
    # Arrange
    announce(
        build_announced_entry_point("FIRST", ElsewhereBackend),
        build_announced_entry_point("SECOND", ElsewhereBackend),
    )

    # Act
    storage = StorageConfig(root_path=str(tmp_path))

    # Assert
    assert storage.warehouse_kind == WarehouseKind.GIT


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


def test_an_announced_kind_reads_a_setting_of_its_own(
    announce: Callable[..., None], tmp_path: Path
) -> None:
    # Arrange
    announce(build_announced_entry_point(ELSEWHERE, ElsewhereBackend))
    storage = StorageConfig.model_validate(
        {
            "warehouse_kind": ELSEWHERE,
            "root_path": str(tmp_path),
            "warehouse_settings": {"tidy_cron": "0 30 * * * *"},
        }
    )

    # Act
    persistence = build_persistence(build_warehouse_dependencies(storage))

    # Assert
    try:
        assert persistence.scheduled_jobs is not None
        assert [job.cron for job in persistence.scheduled_jobs.list_scheduled_jobs()] == [
            "0 30 * * * *"
        ]
    finally:
        persistence.stop()


def test_a_kind_whose_backend_declares_no_settings_type_is_refused_naming_it(
    announce: Callable[..., None],
) -> None:
    # Arrange
    announce(build_announced_entry_point("SETTINGSLESS", SettingslessBackend))  # type: ignore[arg-type]

    # Act / Assert
    with pytest.raises(
        ValidationError, match="SETTINGSLESS warehouse backend declares no settings_type"
    ):
        StorageConfig(warehouse_kind="SETTINGSLESS")


def test_the_hash_process_count_of_the_settings_reaches_the_git_warehouse(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """The setting is only worth having where it reaches the hashing of a save."""
    # Arrange
    storage = StorageConfig.model_validate(
        {
            "warehouse_kind": WarehouseKind.GIT,
            "root_path": str(tmp_path),
            "warehouse_settings": {"hash_process_count": 3},
        }
    )
    warehouse = build_warehouse(build_warehouse_dependencies(storage))
    warehouse.projects.create(ProjectModel(name="acme"))
    asked: list[int | None] = []
    real = git_module.write_objects_from_files

    def recording(root: Path, paths: Sequence[Path], process_count: int | None = None) -> list[str]:
        asked.append(process_count)
        return real(root, paths, process_count)

    monkeypatch.setattr(git_module, "write_objects_from_files", recording)

    # Act
    warehouse.networks.add(
        NetworkModel(name="grid", project_name="acme", framework_name="pypsa"), title="v1"
    )

    # Assert
    assert asked == [3]
