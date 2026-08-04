"""The `durable` config section: off unless a deployment asks for it."""

from __future__ import annotations

import json
from pathlib import Path

import pytest
from tz_ps_datawarehouse import StorageConfig
from tz_ps_datawarehouse.config import DEFAULT_ROOT_PATH

from tz_ps_composer.dependencies import ENV_VAR, get_config, reset_dependencies
from tz_ps_composer.durability import DurabilityConfig, workflows_url


@pytest.fixture(autouse=True)
def _drop_cached_config() -> None:
    reset_dependencies()


def test_durability_is_off_when_no_section_is_configured(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setenv(ENV_VAR, "{}")

    # The default path must never pay for dbos, so absence has to mean off.
    assert not get_config(DurabilityConfig).enabled


def test_storage_defaults_to_one_root_for_both_databases(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setenv(ENV_VAR, "{}")

    storage = get_config(StorageConfig)

    # One decision, two databases: job history must not sit on DBOS's retention clock.
    assert storage.resolved_root_path() == Path(DEFAULT_ROOT_PATH).expanduser()
    assert storage.jobs_url() != workflows_url(storage)
    assert storage.jobs_url().startswith("sqlite:///")
    assert workflows_url(storage).startswith("sqlite:///")
    assert workflows_url(storage).endswith("/state/dbos.sqlite")


def test_the_section_switches_durability_on(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv(ENV_VAR, json.dumps({"durable": {"enabled": True}}))

    assert get_config(DurabilityConfig).enabled


def test_moving_storage_moves_both_databases(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv(ENV_VAR, json.dumps({"storage": {"root_path": "/tmp/elsewhere"}}))

    storage = get_config(StorageConfig)

    assert storage.jobs_url().startswith("sqlite:////tmp/elsewhere/state/")
    assert workflows_url(storage).startswith("sqlite:////tmp/elsewhere/state/")


def test_an_unknown_key_in_the_section_is_rejected(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv(ENV_VAR, json.dumps({"durable": {"enbaled": True}}))

    # extra="forbid" on Config: a typo must not silently leave durability off.
    with pytest.raises(Exception, match="durable"):
        get_config(DurabilityConfig)
