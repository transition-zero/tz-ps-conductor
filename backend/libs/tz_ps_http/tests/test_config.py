from __future__ import annotations

import json
from pathlib import Path

import pytest
from tz_ps_http.config import DEFAULT_HOST, DEFAULT_PORT, HttpServerConfig

from tz_ps_composer.dependencies import ENV_VAR, get_config, reset_dependencies


def _use_config(
    monkeypatch: pytest.MonkeyPatch, directory: Path, sections: dict[str, object]
) -> None:
    config_file = directory / "config.json"
    config_file.write_text(json.dumps(sections), encoding="utf-8")
    monkeypatch.setenv(ENV_VAR, str(config_file))
    reset_dependencies()


def test_defaults_when_its_key_is_absent(monkeypatch: pytest.MonkeyPatch, tmp_path: Path) -> None:
    _use_config(monkeypatch, tmp_path, {"warehouse": {"kind": "JSON"}})

    config = get_config(HttpServerConfig)

    assert (config.host, config.port) == (DEFAULT_HOST, DEFAULT_PORT)


def test_reads_the_bind_address_from_its_key(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    _use_config(monkeypatch, tmp_path, {"http_server": {"host": "127.0.0.1", "port": 9000}})

    config = get_config(HttpServerConfig)

    assert (config.host, config.port) == ("127.0.0.1", 9000)


def test_the_config_declares_the_key_it_is_read_from() -> None:
    assert HttpServerConfig.key == "http_server"
