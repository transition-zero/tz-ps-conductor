from __future__ import annotations

import json
from pathlib import Path

import pytest
from tz_ps_http.config import DEFAULT_HOST, DEFAULT_PORT, HttpServerConfig

from tz_ps_conductor import InvalidConfigError
from tz_ps_conductor.dependencies import ENV_VAR, clear_dependencies, get_config


def _use_config(
    monkeypatch: pytest.MonkeyPatch, directory: Path, sections: dict[str, object]
) -> None:
    config_file = directory / "config.json"
    config_file.write_text(json.dumps(sections), encoding="utf-8")
    monkeypatch.setenv(ENV_VAR, str(config_file))
    clear_dependencies()


def test_defaults_when_its_key_is_absent(monkeypatch: pytest.MonkeyPatch, tmp_path: Path) -> None:
    _use_config(monkeypatch, tmp_path, {"solver": {"kind": "highs"}})

    config = get_config(HttpServerConfig)

    assert (config.host, config.port) == (DEFAULT_HOST, DEFAULT_PORT)


def test_reads_the_bind_address_from_its_key(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    _use_config(monkeypatch, tmp_path, {"http_server": {"host": "0.0.0.0", "port": 9000}})

    config = get_config(HttpServerConfig)

    assert (config.host, config.port) == ("0.0.0.0", 9000)


def test_the_config_declares_the_key_it_is_read_from() -> None:
    assert HttpServerConfig.key == "http_server"


def test_binds_to_the_loopback_address_by_default() -> None:
    assert DEFAULT_HOST == "127.0.0.1"


def test_allows_no_cross_origin_caller_by_default() -> None:
    assert HttpServerConfig().allowed_origins == []


def test_reads_the_allowed_origins_from_its_key(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    _use_config(
        monkeypatch, tmp_path, {"http_server": {"allowed_origins": ["https://example.github.io"]}}
    )

    config = get_config(HttpServerConfig)

    assert config.allowed_origins == ["https://example.github.io"]


@pytest.mark.parametrize(
    "entry", ["https://conductor.example.com", "conductor.example.com:http", ""]
)
def test_refuses_an_allowed_host_that_is_not_a_host_name(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path, entry: str
) -> None:
    _use_config(
        monkeypatch, tmp_path, {"http_server": {"host": "0.0.0.0", "allowed_hosts": [entry]}}
    )

    with pytest.raises(InvalidConfigError, match="allowed_hosts"):
        get_config(HttpServerConfig)
