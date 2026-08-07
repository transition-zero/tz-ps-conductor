from __future__ import annotations

import pytest
from pydantic import ValidationError
from tz_ps_datawarehouse import StorageConfig
from tz_ps_durable_runner import DurableConfig, workflows_url


def test_defaults_are_three_attempts() -> None:
    config = DurableConfig()

    assert config.max_attempts == 3
    assert config.worker_concurrency == 4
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


def test_the_workflows_database_is_separate_from_the_jobs_database() -> None:
    storage = StorageConfig(root_path="/tmp/example")

    assert workflows_url(storage) != storage.jobs_url()
    assert workflows_url(storage).endswith("dbos.sqlite")
