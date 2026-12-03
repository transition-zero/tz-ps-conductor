from __future__ import annotations

import json
import logging
from pathlib import Path

import pytest
from fastapi.testclient import TestClient
from pydantic import ValidationError
from tz_ps_http.app import build_app
from tz_ps_http.mcp import config as mcp_settings

from tz_ps_conductor.dependencies import ENV_VAR


@pytest.mark.parametrize(("host", "warns"), [("0.0.0.0", True), ("127.0.0.1", False)])
def test_mcp_enabled_on_a_host_that_is_not_loopback_is_logged_at_start_up(
    monkeypatch: pytest.MonkeyPatch,
    tmp_path: Path,
    caplog: pytest.LogCaptureFixture,
    host: str,
    warns: bool,
) -> None:
    # Arrange
    config = {
        "storage": {"root_path": str(tmp_path / "root")},
        "http_server": {"host": host},
        "mcp": {"enabled": True},
    }
    monkeypatch.setenv(ENV_VAR, json.dumps(config))
    # Logging is configured as the app starts, after which the package loggers do not
    # propagate to caplog's root handler.
    caplog.set_level(logging.WARNING, logger=mcp_settings.logger.name)
    mcp_settings.logger.addHandler(caplog.handler)

    # Act
    try:
        with TestClient(build_app(), base_url="http://127.0.0.1:8080"):
            pass
    finally:
        mcp_settings.logger.removeHandler(caplog.handler)

    # Assert
    assert (f"{host} is not a loopback host" in caplog.text) is warns


def test_a_response_cap_that_is_not_positive_is_refused() -> None:
    # Act
    with pytest.raises(ValidationError) as refused:
        mcp_settings.McpConfig(max_response_bytes=0)

    # Assert
    assert "max_response_bytes" in str(refused.value)
