from __future__ import annotations

from pathlib import Path

import pytest
from pydantic import ValidationError
from tz_ps_datawarehouse import PostgresqlLimits, StorageConfig, WarehouseKind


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
    assert storage.warehouse_kind == WarehouseKind.POSTGRESQL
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


@pytest.mark.parametrize(
    "url",
    ["postgresql+asyncpg://composer@db.internal", "postgresql+asyncpg://composer@db.internal/"],
)
def test_a_database_url_naming_no_database_is_refused(url: str) -> None:
    # Act / Assert
    with pytest.raises(ValidationError, match="must name its database"):
        StorageConfig(warehouse_kind=WarehouseKind.POSTGRESQL, warehouse_url=url)


def test_the_warehouse_location_of_a_postgresql_kind_is_its_database_url() -> None:
    # Arrange
    storage = StorageConfig(warehouse_kind=WarehouseKind.POSTGRESQL, warehouse_url=_DATABASE_URL)

    # Act
    location = storage.warehouse_location

    # Assert
    assert location == _DATABASE_URL


def test_the_warehouse_location_leaves_out_the_query_string() -> None:
    # Arrange
    storage = StorageConfig(
        warehouse_kind=WarehouseKind.POSTGRESQL,
        warehouse_url=f"{_DATABASE_URL}?password=hunter2&sslmode=require",
    )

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


@pytest.mark.parametrize("kind", [WarehouseKind.GIT, WarehouseKind.NON_VERSIONED])
def test_a_deleted_networks_cron_for_a_kind_that_reads_none_is_refused(
    kind: WarehouseKind,
) -> None:
    # Act / Assert
    with pytest.raises(ValidationError, match="deleted_networks_cron is read only"):
        StorageConfig(warehouse_kind=kind, deleted_networks_cron="0 0 * * * *")


def test_postgresql_limits_left_out_take_their_defaults() -> None:
    # Act
    storage = StorageConfig(warehouse_kind=WarehouseKind.POSTGRESQL, warehouse_url=_DATABASE_URL)

    # Assert
    assert storage.postgresql_limits == PostgresqlLimits(
        pool_size=10,
        max_overflow=40,
        connect_timeout_seconds=10.0,
        command_timeout_seconds=60.0,
        call_timeout_seconds=300.0,
    )


def test_postgresql_limits_are_read_from_the_document_and_the_rest_keep_their_defaults() -> None:
    # Act
    storage = StorageConfig.model_validate(
        {
            "warehouse_kind": "POSTGRESQL",
            "warehouse_url": _DATABASE_URL,
            "postgresql_limits": {"pool_size": 20, "command_timeout_seconds": 120},
        }
    )

    # Assert
    assert storage.postgresql_limits == PostgresqlLimits(
        pool_size=20, command_timeout_seconds=120.0
    )


def test_a_misspelt_postgresql_limit_is_refused() -> None:
    # Act / Assert
    with pytest.raises(ValidationError, match="pool_sise"):
        StorageConfig.model_validate(
            {
                "warehouse_kind": "POSTGRESQL",
                "warehouse_url": _DATABASE_URL,
                "postgresql_limits": {"pool_sise": 20},
            }
        )


@pytest.mark.parametrize(
    "limit",
    [
        "pool_size",
        "connect_timeout_seconds",
        "command_timeout_seconds",
        "call_timeout_seconds",
    ],
)
def test_a_postgresql_limit_of_zero_is_refused(limit: str) -> None:
    # Act / Assert
    with pytest.raises(ValidationError, match=limit):
        PostgresqlLimits.model_validate({limit: 0})


def test_a_negative_max_overflow_is_refused() -> None:
    # Act / Assert
    with pytest.raises(ValidationError, match="max_overflow"):
        PostgresqlLimits(max_overflow=-1)


@pytest.mark.parametrize("kind", [WarehouseKind.GIT, WarehouseKind.NON_VERSIONED])
def test_postgresql_limits_for_a_kind_that_reads_none_are_refused(kind: WarehouseKind) -> None:
    # Act / Assert
    with pytest.raises(ValidationError, match="postgresql_limits is read only"):
        StorageConfig(warehouse_kind=kind, postgresql_limits=PostgresqlLimits(pool_size=20))
