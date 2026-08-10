from __future__ import annotations

import json
from pathlib import Path
from unittest.mock import MagicMock

import pytest
import tz_ps_http.__main__ as entrypoint
from tz_ps_http.routes import runner_dependency, warehouse_dependency

from tz_ps_composer import get_runner, get_warehouse
from tz_ps_composer.dependencies import ENV_VAR, reset_dependencies


def test_runner_dependency_returns_the_shared_runner() -> None:
    assert runner_dependency() is get_runner()


def test_warehouse_dependency_returns_the_shared_warehouse() -> None:
    assert warehouse_dependency() is get_warehouse()


def test_main_starts_uvicorn_on_the_configured_address(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    run = MagicMock()
    monkeypatch.setattr("uvicorn.run", run)
    config_file = tmp_path / "config.json"
    config_file.write_text(
        json.dumps({"http_server": {"host": "127.0.0.1", "port": 9999}}), encoding="utf-8"
    )
    monkeypatch.setenv(ENV_VAR, str(config_file))
    reset_dependencies()

    entrypoint.main()

    run.assert_called_once()
    assert run.call_args.kwargs == {"host": "127.0.0.1", "port": 9999}


def test_main_ignores_bare_host_and_port_env_vars(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    run = MagicMock()
    monkeypatch.setattr("uvicorn.run", run)
    config_file = tmp_path / "config.json"
    config_file.write_text(json.dumps({"http_server": {"port": 8081}}), encoding="utf-8")
    monkeypatch.setenv(ENV_VAR, str(config_file))
    monkeypatch.setenv("PORT", "9999")
    reset_dependencies()

    entrypoint.main()

    assert run.call_args.kwargs["port"] == 8081
