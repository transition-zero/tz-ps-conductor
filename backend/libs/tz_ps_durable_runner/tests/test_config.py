from __future__ import annotations

from collections.abc import Callable

import pytest
from pydantic import ValidationError
from tz_ps_datawarehouse import StorageConfig, WarehouseKind
from tz_ps_datawarehouse.adapters.outbound.git_document_store.backends import NonVersionedBackend
from tz_ps_datawarehouse.adapters.outbound.postgresql.settings import PostgresqlSettings
from tz_ps_durable_runner import DurableConfig, RetryPolicy, build_workflows_url
from tz_ps_testing.announced_entry_point import build_announced_entry_point

ELSEWHERE = "ELSEWHERE"


class ElsewhereBackend(NonVersionedBackend):
    kind = ELSEWHERE


def test_defaults_are_three_attempts() -> None:
    config = DurableConfig()

    assert config.max_attempts == 3
    assert config.worker_concurrency == 2
    assert config.backoff_seconds == 2.0
    assert config.backoff_rate == 2.0


def test_the_section_is_named_durable() -> None:
    assert DurableConfig.key == "durable"


def test_a_misspelt_field_is_refused() -> None:
    with pytest.raises(ValidationError):
        DurableConfig.model_validate({"max_attempt": 5})


@pytest.mark.parametrize("field", ["max_attempts", "worker_concurrency"])
def test_a_count_below_one_is_refused(field: str) -> None:
    with pytest.raises(ValidationError):
        DurableConfig.model_validate({field: 0})


def test_a_cancel_poll_defaults_to_one_second() -> None:
    assert DurableConfig().cancel_poll_seconds == 1.0


@pytest.mark.parametrize("seconds", [0.0, -1.0])
def test_a_cancel_poll_of_zero_or_less_is_refused(seconds: float) -> None:
    with pytest.raises(ValidationError, match="greater than 0"):
        DurableConfig.model_validate({"cancel_poll_seconds": seconds})


def test_the_retry_policy_carries_the_configured_values() -> None:
    config = DurableConfig(max_attempts=5, backoff_seconds=1.5, backoff_rate=3.0)

    assert config.retry_policy == RetryPolicy(max_attempts=5, backoff_seconds=1.5, backoff_rate=3.0)


def test_only_the_last_allowed_attempt_is_final() -> None:
    policy = RetryPolicy(max_attempts=3, backoff_seconds=1.0, backoff_rate=2.0)

    assert not policy.is_final_attempt(2)
    assert policy.is_final_attempt(3)


def test_the_backoff_grows_by_the_rate() -> None:
    policy = RetryPolicy(max_attempts=3, backoff_seconds=2.0, backoff_rate=3.0)

    assert policy.calculate_backoff_seconds(1) == 2.0
    assert policy.calculate_backoff_seconds(2) == 6.0


def test_the_workflows_database_is_separate_from_the_jobs_database() -> None:
    storage = StorageConfig(root_path="/tmp/example")

    assert build_workflows_url(storage) != storage.jobs_url
    assert build_workflows_url(storage).endswith("dbos.sqlite")


@pytest.mark.parametrize(
    ("warehouse_url", "workflows_url"),
    [
        (
            "postgresql+asyncpg://composer@db.internal:5433/composer?host=/run/pg",
            "postgresql://composer@db.internal:5433/composer?host=/run/pg",
        ),
        ("postgresql+asyncpg:///composer?host=/run/pg", "postgresql:///composer?host=/run/pg"),
    ],
)
def test_a_postgresql_warehouse_keeps_the_workflows_in_its_own_database(
    warehouse_url: str, workflows_url: str
) -> None:
    storage = StorageConfig(
        warehouse_kind=WarehouseKind.POSTGRESQL,
        warehouse_settings=PostgresqlSettings(url=warehouse_url),
    )

    assert build_workflows_url(storage) == workflows_url


def test_a_kind_that_offers_no_workflows_database_keeps_the_workflows_in_sqlite(
    announce: Callable[..., None],
) -> None:
    # Arrange
    announce(build_announced_entry_point(ELSEWHERE, ElsewhereBackend))
    storage = StorageConfig(warehouse_kind=ELSEWHERE, root_path="/tmp/example")

    # Act
    workflows_url = build_workflows_url(storage)

    # Assert
    assert workflows_url.endswith("dbos.sqlite")


def test_a_process_beats_every_10_seconds_and_is_taken_over_after_5_minutes() -> None:
    config = DurableConfig()

    assert (config.heartbeat_seconds, config.takeover_seconds) == (10.0, 300.0)


def test_a_take_over_limit_no_longer_than_the_heartbeat_is_refused() -> None:
    with pytest.raises(ValidationError, match="takeover_seconds must be longer"):
        DurableConfig(heartbeat_seconds=10.0, takeover_seconds=10.0)
