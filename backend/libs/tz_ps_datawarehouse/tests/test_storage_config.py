from __future__ import annotations

from pathlib import Path

import pytest
from pydantic import ValidationError
from tz_ps_datawarehouse import StorageConfig, WarehouseKind


def test_the_object_store_sits_beside_the_state_under_the_root(tmp_path: Path) -> None:
    storage = StorageConfig(root_path=str(tmp_path))

    assert storage.object_store_path == tmp_path / "objects"


def test_the_object_store_root_expands_a_home_relative_root() -> None:
    storage = StorageConfig(root_path="~/tz-ps-composer")

    assert storage.object_store_path == Path.home() / "tz-ps-composer" / "objects"


def test_the_object_store_root_is_not_the_state_root(tmp_path: Path) -> None:
    """A key would otherwise address the jobs database and write over it."""
    storage = StorageConfig(root_path=str(tmp_path))

    assert storage.object_store_path != storage.state_path


_DATABASE_URL = "postgresql+asyncpg://db.internal:5432/warehouse"
_DATABASE_URL_WITH_A_PASSWORD = (
    "postgresql+asyncpg://warehouse:secret@db.internal/warehouse"  # trufflehog:ignore
)


def test_the_postgresql_kind_reads_its_database_url() -> None:
    # Act
    storage = StorageConfig.model_validate(
        {"warehouse_kind": "POSTGRESQL", "warehouse_url": _DATABASE_URL}
    )

    # Assert
    assert storage.warehouse_kind is WarehouseKind.POSTGRESQL
    assert storage.warehouse_url == _DATABASE_URL


def test_the_postgresql_kind_without_a_database_url_is_refused() -> None:
    # Act / Assert
    with pytest.raises(ValidationError, match="warehouse_url"):
        StorageConfig(warehouse_kind=WarehouseKind.POSTGRESQL)


@pytest.mark.parametrize("kind", [WarehouseKind.GIT, WarehouseKind.NON_VERSIONED])
def test_a_database_url_for_a_kind_that_reads_none_is_refused(kind: WarehouseKind) -> None:
    # Act / Assert
    with pytest.raises(ValidationError, match="POSTGRESQL"):
        StorageConfig(warehouse_kind=kind, warehouse_url=_DATABASE_URL)


def test_a_database_url_that_carries_a_password_is_refused() -> None:
    # Act / Assert
    with pytest.raises(ValidationError, match="PGPASSWORD"):
        StorageConfig(
            warehouse_kind=WarehouseKind.POSTGRESQL,
            warehouse_url=_DATABASE_URL_WITH_A_PASSWORD,
        )


@pytest.mark.parametrize(
    "url", ["postgresql://db.internal/warehouse", "postgresql+psycopg://db.internal/warehouse"]
)
def test_a_database_url_naming_another_driver_is_refused(url: str) -> None:
    # Act / Assert
    with pytest.raises(ValidationError, match=r"postgresql\+asyncpg"):
        StorageConfig(warehouse_kind=WarehouseKind.POSTGRESQL, warehouse_url=url)


def test_the_warehouse_location_of_a_postgresql_kind_is_its_database_url() -> None:
    # Arrange
    storage = StorageConfig(warehouse_kind=WarehouseKind.POSTGRESQL, warehouse_url=_DATABASE_URL)

    # Act
    location = storage.warehouse_location

    # Assert
    assert location == _DATABASE_URL


def test_the_warehouse_location_of_a_file_kind_is_its_root(tmp_path: Path) -> None:
    # Arrange
    storage = StorageConfig(root_path=str(tmp_path))

    # Act
    location = storage.warehouse_location

    # Assert
    assert location == str(tmp_path)


def test_a_postgresql_kind_writes_a_keyframe_every_fifty_changes_by_default() -> None:
    # Act
    storage = StorageConfig(warehouse_kind=WarehouseKind.POSTGRESQL, warehouse_url=_DATABASE_URL)

    # Assert
    assert storage.keyframe_interval == 50


def test_the_postgresql_kind_reads_its_keyframe_interval() -> None:
    # Act
    storage = StorageConfig.model_validate(
        {"warehouse_kind": "POSTGRESQL", "warehouse_url": _DATABASE_URL, "keyframe_interval": 7}
    )

    # Assert
    assert storage.keyframe_interval == 7


@pytest.mark.parametrize("interval", [0, -1])
def test_a_keyframe_interval_below_one_is_refused(interval: int) -> None:
    # Act / Assert
    with pytest.raises(ValidationError, match="keyframe_interval"):
        StorageConfig(
            warehouse_kind=WarehouseKind.POSTGRESQL,
            warehouse_url=_DATABASE_URL,
            keyframe_interval=interval,
        )


@pytest.mark.parametrize("kind", [WarehouseKind.GIT, WarehouseKind.NON_VERSIONED])
def test_a_keyframe_interval_for_a_kind_that_reads_none_is_refused(kind: WarehouseKind) -> None:
    # Act / Assert
    with pytest.raises(ValidationError, match="keyframe_interval is read only"):
        StorageConfig(warehouse_kind=kind, keyframe_interval=50)


def test_a_postgresql_kind_archives_after_thirty_days_by_default() -> None:
    # Act
    storage = StorageConfig(warehouse_kind=WarehouseKind.POSTGRESQL, warehouse_url=_DATABASE_URL)

    # Assert
    assert storage.archive_after_days == 30


def test_the_postgresql_kind_reads_its_archive_period() -> None:
    # Act
    storage = StorageConfig.model_validate(
        {"warehouse_kind": "POSTGRESQL", "warehouse_url": _DATABASE_URL, "archive_after_days": 90}
    )

    # Assert
    assert storage.archive_after_days == 90


@pytest.mark.parametrize("days", [1, 0])
def test_an_archive_period_below_two_days_is_refused(days: int) -> None:
    # Act / Assert
    with pytest.raises(ValidationError, match="archive_after_days"):
        StorageConfig(
            warehouse_kind=WarehouseKind.POSTGRESQL,
            warehouse_url=_DATABASE_URL,
            archive_after_days=days,
        )


@pytest.mark.parametrize("kind", [WarehouseKind.GIT, WarehouseKind.NON_VERSIONED])
def test_an_archive_period_for_a_kind_that_reads_none_is_refused(kind: WarehouseKind) -> None:
    # Act / Assert
    with pytest.raises(ValidationError, match="archive_after_days is read only"):
        StorageConfig(warehouse_kind=kind, archive_after_days=30)
