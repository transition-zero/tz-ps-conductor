from __future__ import annotations

import json
from pathlib import Path

import pytest
from tz_ps_datawarehouse import StorageConfig
from tz_ps_datawarehouse.config import DEFAULT_ROOT_PATH
from tz_ps_durable_runner import DurableConfig, build_workflows_url

from tz_ps_composer.dependencies import ENV_VAR, get_config, reset_dependencies


@pytest.fixture(autouse=True)
def _drop_cached_config() -> None:
    reset_dependencies()


def test_the_defaults_apply_when_no_section_is_configured(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setenv(ENV_VAR, "{}")

    assert get_config(DurableConfig) == DurableConfig()


def test_storage_defaults_to_one_root_for_both_databases(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setenv(ENV_VAR, "{}")

    storage = get_config(StorageConfig)

    assert storage.resolved_root_path == Path(DEFAULT_ROOT_PATH).expanduser()
    assert storage.jobs_url != build_workflows_url(storage)
    assert storage.jobs_url.startswith("sqlite:///")
    assert build_workflows_url(storage).startswith("sqlite:///")
    assert build_workflows_url(storage).endswith("/state/dbos.sqlite")


def test_the_section_tunes_the_retry_policy(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv(
        ENV_VAR, json.dumps({"durable": {"max_attempts": 5, "worker_concurrency": 2}})
    )

    config = get_config(DurableConfig)

    assert config.max_attempts == 5
    assert config.worker_concurrency == 2


def test_moving_storage_moves_both_databases(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv(ENV_VAR, json.dumps({"storage": {"root_path": "/tmp/elsewhere"}}))

    storage = get_config(StorageConfig)

    assert storage.jobs_url.startswith("sqlite:////tmp/elsewhere/state/")
    assert build_workflows_url(storage).startswith("sqlite:////tmp/elsewhere/state/")


def test_an_unknown_key_in_the_section_is_rejected(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv(ENV_VAR, json.dumps({"durable": {"max_attemtps": 5}}))

    # `extra="forbid"` on Config is what rejects it; an unclaimed *section* is ignored.
    with pytest.raises(Exception, match="durable"):
        get_config(DurableConfig)
