from __future__ import annotations

import pickle
from pathlib import Path

import pytest
from pydantic import ValidationError
from tz_ps_datawarehouse import (
    PostgresqlLimits,
    StorageConfig,
    WarehouseKind,
    WarehouseSettings,
    build_log_location,
    find_workflows_url,
)
from tz_ps_datawarehouse.adapters.outbound.git_document_store.settings import (
    GitSettings,
    NonVersionedSettings,
)
from tz_ps_datawarehouse.adapters.outbound.postgresql.settings import PostgresqlSettings


def test_the_object_store_sits_beside_the_state_under_the_root(tmp_path: Path) -> None:
    storage = StorageConfig(root_path=str(tmp_path))

    assert storage.object_store_path == tmp_path / "objects"


def test_the_object_store_root_expands_a_home_relative_root() -> None:
    storage = StorageConfig(root_path="~/tz-ps-conductor")

    assert storage.object_store_path == Path.home() / "tz-ps-conductor" / "objects"


def test_the_object_store_root_is_not_the_state_root(tmp_path: Path) -> None:
    """A key would otherwise address the jobs database and write over it."""
    storage = StorageConfig(root_path=str(tmp_path))

    assert storage.object_store_path != storage.state_path


URL = "postgresql+asyncpg://db.internal:5432/warehouse"
_URL_WITH_A_PASSWORD = (
    "postgresql+asyncpg://warehouse:secret@db.internal/warehouse"  # trufflehog:ignore
)


def _build_postgresql_storage(url: str) -> StorageConfig:
    return StorageConfig.model_validate(
        {"warehouse_kind": "POSTGRESQL", "warehouse_settings": {"url": url}}
    )


def test_the_postgresql_kind_reads_its_settings() -> None:
    # Act
    storage = StorageConfig.model_validate(
        {"warehouse_kind": "POSTGRESQL", "warehouse_settings": {"url": URL, "keyframe_interval": 7}}
    )

    # Assert
    assert storage.get_warehouse_settings(PostgresqlSettings) == PostgresqlSettings(
        url=URL, keyframe_interval=7
    )


def test_the_postgresql_kind_without_settings_is_refused() -> None:
    # Act / Assert
    with pytest.raises(ValidationError, match=r"warehouse_settings\.url"):
        StorageConfig(warehouse_kind=WarehouseKind.POSTGRESQL)


@pytest.mark.parametrize(
    ("kind", "settings"),
    [(WarehouseKind.GIT, GitSettings()), (WarehouseKind.NON_VERSIONED, NonVersionedSettings())],
)
def test_a_kind_whose_settings_the_file_leaves_out_takes_their_defaults(
    kind: WarehouseKind, settings: WarehouseSettings
) -> None:
    # Act
    storage = StorageConfig(warehouse_kind=kind)

    # Assert
    assert storage.warehouse_settings == settings
    assert "warehouse_settings" not in storage.model_fields_set


def test_a_setting_of_another_kind_is_refused() -> None:
    # Act / Assert
    with pytest.raises(ValidationError, match=r"warehouse_settings\.git_path"):
        StorageConfig.model_validate(
            {"warehouse_kind": "NON_VERSIONED", "warehouse_settings": {"git_path": "/usr/bin/git"}}
        )


def test_a_misspelt_setting_is_refused() -> None:
    # Act / Assert
    with pytest.raises(ValidationError, match="keyframe_intreval"):
        StorageConfig.model_validate(
            {
                "warehouse_kind": "POSTGRESQL",
                "warehouse_settings": {"url": URL, "keyframe_intreval": 7},
            }
        )


@pytest.mark.parametrize(
    ("raw", "settings"),
    [
        (
            {"warehouse_kind": "GIT", "git_path": "/opt/git/bin/git"},
            GitSettings(git_path="/opt/git/bin/git"),
        ),
        ({"warehouse_kind": "POSTGRESQL", "warehouse_url": URL}, PostgresqlSettings(url=URL)),
        (
            {
                "warehouse_kind": "POSTGRESQL",
                "keyframe_interval": 7,
                "warehouse_settings": {"url": URL},
            },
            PostgresqlSettings(url=URL, keyframe_interval=7),
        ),
        (
            {
                "warehouse_kind": "POSTGRESQL",
                "postgresql_limits": {"pool_size": 3},
                "warehouse_settings": {"url": URL},
            },
            PostgresqlSettings(url=URL, limits=PostgresqlLimits(pool_size=3)),
        ),
    ],
)
def test_a_retired_key_moves_under_the_kind_that_owns_it(
    raw: dict[str, object], settings: WarehouseSettings
) -> None:
    # Act
    storage = StorageConfig.model_validate(raw)

    # Assert
    assert storage.warehouse_settings == settings


def test_a_hash_process_count_is_read_from_the_warehouse_settings() -> None:
    # Act
    storage = StorageConfig.model_validate({"warehouse_settings": {"hash_process_count": 6}})

    # Assert
    assert storage.get_warehouse_settings(GitSettings).hash_process_count == 6


def test_a_hash_process_count_below_one_is_refused() -> None:
    # Act, Assert
    with pytest.raises(ValidationError):
        StorageConfig.model_validate({"warehouse_settings": {"hash_process_count": 0}})


def test_a_retired_git_path_moves_when_the_file_names_no_kind() -> None:
    # Act
    storage = StorageConfig.model_validate({"git_path": "/opt/git/bin/git"})

    # Assert
    assert storage.get_warehouse_settings(GitSettings).git_path == "/opt/git/bin/git"


def test_a_moved_key_logs_where_it_moved_and_until_when(caplog: pytest.LogCaptureFixture) -> None:
    # Act
    StorageConfig.model_validate({"git_path": "/opt/git/bin/git"})

    # Assert
    assert (
        "storage.git_path moved to storage.warehouse_settings.git_path; "
        "the old place is read until 2027-02-11"
    ) in caplog.messages


def test_a_key_already_in_its_new_place_wins_over_the_retired_one() -> None:
    # Act
    storage = StorageConfig.model_validate(
        {"git_path": "/old/git", "warehouse_settings": {"git_path": "/new/git"}}
    )

    # Assert
    assert storage.get_warehouse_settings(GitSettings).git_path == "/new/git"


@pytest.mark.parametrize(
    ("raw", "message"),
    [
        (
            {"warehouse_kind": "NON_VERSIONED", "git_path": "/opt/git/bin/git"},
            r"storage\.git_path is read only when warehouse_kind is GIT",
        ),
        (
            {"warehouse_kind": "GIT", "keyframe_interval": 7},
            r"storage\.keyframe_interval is read only when warehouse_kind is POSTGRESQL",
        ),
    ],
)
def test_a_retired_key_beside_a_kind_that_does_not_own_it_is_refused_naming_its_kind(
    raw: dict[str, object], message: str
) -> None:
    # Act / Assert
    with pytest.raises(ValidationError, match=message):
        StorageConfig.model_validate(raw)


def test_a_null_retired_key_is_dropped_whatever_the_kind() -> None:
    # Act
    storage = StorageConfig.model_validate({"warehouse_kind": "NON_VERSIONED", "git_path": None})

    # Assert
    assert storage.warehouse_settings == NonVersionedSettings()
    assert "warehouse_settings" not in storage.model_fields_set


def test_null_settings_are_refused() -> None:
    # Act / Assert
    with pytest.raises(ValidationError, match="warehouse_settings"):
        StorageConfig.model_validate({"warehouse_settings": None})


def test_an_unknown_kind_beside_settings_reports_only_the_kind() -> None:
    # Act
    with pytest.raises(ValidationError) as raised:
        StorageConfig.model_validate({"warehouse_kind": "NOWHERE", "warehouse_settings": {"x": 1}})

    # Assert
    assert [error["loc"] for error in raised.value.errors()] == [("warehouse_kind",)]


def test_settings_of_another_type_are_a_type_error() -> None:
    # Act / Assert
    with pytest.raises(TypeError):
        StorageConfig().get_warehouse_settings(PostgresqlSettings)


def test_a_config_with_postgresql_settings_survives_a_pickle() -> None:
    # Arrange
    storage = StorageConfig(
        warehouse_kind=WarehouseKind.POSTGRESQL, warehouse_settings=PostgresqlSettings(url=URL)
    )

    # Act
    unpickled = pickle.loads(pickle.dumps(storage))

    # Assert
    assert unpickled == storage


def test_a_config_with_postgresql_settings_survives_a_json_round_trip() -> None:
    # Arrange
    storage = StorageConfig(
        warehouse_kind=WarehouseKind.POSTGRESQL, warehouse_settings=PostgresqlSettings(url=URL)
    )

    # Act
    restored = StorageConfig.model_validate_json(storage.model_dump_json())

    # Assert
    assert restored == storage
    assert isinstance(restored.warehouse_settings, PostgresqlSettings)


def test_a_database_url_that_carries_a_password_is_refused_without_repeating_it() -> None:
    # Act
    with pytest.raises(ValidationError, match="PGPASSWORD") as raised:
        _build_postgresql_storage(_URL_WITH_A_PASSWORD)

    # Assert
    assert "input_value" not in str(raised.value)


def test_postgresql_settings_refuse_a_password_without_repeating_it() -> None:
    # Act
    with pytest.raises(ValidationError, match="PGPASSWORD") as raised:
        PostgresqlSettings.model_validate({"url": _URL_WITH_A_PASSWORD})

    # Assert
    assert "input_value" not in str(raised.value)


@pytest.mark.parametrize(
    "url", ["postgresql://db.internal/warehouse", "postgresql+psycopg://db.internal/warehouse"]
)
def test_a_database_url_naming_another_driver_is_refused(url: str) -> None:
    # Act / Assert
    with pytest.raises(ValidationError, match=r"url must start postgresql\+asyncpg"):
        _build_postgresql_storage(url)


@pytest.mark.parametrize(
    "url",
    ["postgresql+asyncpg://composer@db.internal", "postgresql+asyncpg://composer@db.internal/"],
)
def test_a_database_url_naming_no_database_is_refused(url: str) -> None:
    # Act / Assert
    with pytest.raises(ValidationError, match="url must name its database"):
        _build_postgresql_storage(url)


def test_the_log_location_of_a_postgresql_kind_is_its_database_url() -> None:
    # Arrange
    storage = _build_postgresql_storage(URL)

    # Act
    location = build_log_location(storage)

    # Assert
    assert location == URL


def test_the_log_location_of_a_postgresql_kind_leaves_out_the_query_string() -> None:
    # Arrange
    storage = _build_postgresql_storage(f"{URL}?password=hunter2&sslmode=require")

    # Act
    location = build_log_location(storage)

    # Assert
    assert location == URL


def test_the_log_location_of_a_file_kind_is_its_root(tmp_path: Path) -> None:
    # Arrange
    storage = StorageConfig(root_path=str(tmp_path))

    # Act
    location = build_log_location(storage)

    # Assert
    assert location == str(tmp_path)


def test_the_workflows_database_of_a_postgresql_kind_drops_the_driver() -> None:
    # Arrange
    storage = _build_postgresql_storage(URL)

    # Act
    url = find_workflows_url(storage)

    # Assert
    assert url == "postgresql://db.internal:5432/warehouse"


def test_the_workflows_database_of_a_postgresql_socket_url_keeps_its_slashes() -> None:
    # Arrange
    storage = _build_postgresql_storage("postgresql+asyncpg:///warehouse?host=/run/postgresql")

    # Act
    url = find_workflows_url(storage)

    # Assert
    assert url == "postgresql:///warehouse?host=/run/postgresql"


def test_a_file_kind_offers_no_workflows_database() -> None:
    # Act
    url = find_workflows_url(StorageConfig())

    # Assert
    assert url is None


def test_a_postgresql_kind_writes_a_keyframe_every_fifty_changes_by_default() -> None:
    # Act
    storage = _build_postgresql_storage(URL)

    # Assert
    assert storage.get_warehouse_settings(PostgresqlSettings).keyframe_interval == 50


@pytest.mark.parametrize("interval", [0, -1])
def test_a_keyframe_interval_below_one_is_refused(interval: int) -> None:
    # Act / Assert
    with pytest.raises(ValidationError, match=r"warehouse_settings\.keyframe_interval"):
        StorageConfig.model_validate(
            {
                "warehouse_kind": "POSTGRESQL",
                "warehouse_settings": {"url": URL, "keyframe_interval": interval},
            }
        )


def test_postgresql_limits_left_out_take_their_defaults() -> None:
    # Act
    storage = _build_postgresql_storage(URL)

    # Assert
    assert storage.get_warehouse_settings(PostgresqlSettings).limits == PostgresqlLimits(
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
            "warehouse_settings": {
                "url": URL,
                "limits": {"pool_size": 20, "command_timeout_seconds": 120},
            },
        }
    )

    # Assert
    assert storage.get_warehouse_settings(PostgresqlSettings).limits == PostgresqlLimits(
        pool_size=20, command_timeout_seconds=120.0
    )


def test_a_misspelt_postgresql_limit_is_refused() -> None:
    # Act / Assert
    with pytest.raises(ValidationError, match="pool_sise"):
        StorageConfig.model_validate(
            {
                "warehouse_kind": "POSTGRESQL",
                "warehouse_settings": {"url": URL, "limits": {"pool_sise": 20}},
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


@pytest.mark.parametrize("cron", ["* * * * * * * *", "0 0 25 * * *", "every hour"])
def test_a_deleted_networks_schedule_dbos_cannot_read_is_refused_naming_the_key(cron: str) -> None:
    # Act / Assert
    with pytest.raises(ValidationError, match=r"warehouse_settings\.deleted_networks_cron"):
        StorageConfig.model_validate(
            {
                "warehouse_kind": "POSTGRESQL",
                "warehouse_settings": {"url": URL, "deleted_networks_cron": cron},
            }
        )


def test_the_deleted_networks_are_removed_each_hour_by_default() -> None:
    # Act
    settings = _build_postgresql_storage(URL).get_warehouse_settings(PostgresqlSettings)

    # Assert
    assert settings.deleted_networks_cron == "0 0 * * * *"
