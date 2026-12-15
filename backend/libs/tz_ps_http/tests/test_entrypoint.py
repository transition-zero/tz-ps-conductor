from __future__ import annotations

import asyncio
import json
import sys
from pathlib import Path
from unittest.mock import MagicMock

import pytest
import tz_ps_http.__main__ as entrypoint
from fastapi.testclient import TestClient
from tz_ps_datawarehouse import StorageConfig
from tz_ps_http.config import GRACEFUL_SHUTDOWN_SECONDS
from tz_ps_http.routes import get_warehouse_dependency

import tz_ps_conductor.dependencies as dependencies
from tz_ps_conductor import get_config, get_warehouse
from tz_ps_conductor.dependencies import ENV_VAR, clear_dependencies


def test_the_runner_is_built_at_startup_and_released_at_shutdown(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    # `tz_ps_http.app` names the FastAPI instance, not the module, so the module has
    # to come from sys.modules.
    app_module = sys.modules["tz_ps_http.app"]
    events: list[str] = []
    monkeypatch.setattr(app_module, "get_runner", lambda: events.append("built"))
    monkeypatch.setattr(app_module, "stop_runner", lambda: events.append("released"))

    with TestClient(app_module.build_app()):
        assert events == ["built"]

    assert events == ["built", "released"]


def test_the_warehouse_is_stopped_at_shutdown_after_the_runner_off_the_event_loop(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    # Arrange
    app_module = sys.modules["tz_ps_http.app"]
    events: list[tuple[str, bool]] = []
    monkeypatch.setattr(app_module, "get_runner", lambda: None)
    monkeypatch.setattr(
        app_module,
        "stop_runner",
        lambda: events.append(("released", _is_loop_running())),
    )
    monkeypatch.setattr(
        app_module,
        "stop_persistence",
        lambda: events.append(("stopped", _is_loop_running())),
    )

    # Act
    with TestClient(app_module.build_app()):
        pass

    # Assert
    assert events == [("released", False), ("stopped", False)]


def test_a_failed_startup_stops_the_runner_before_the_warehouse(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    # Arrange
    app_module = sys.modules["tz_ps_http.app"]
    events: list[str] = []

    def fail_after_the_durable_runtime_launched() -> None:
        raise RuntimeError("the start-up sweep failed")

    monkeypatch.setattr(app_module, "get_runner", fail_after_the_durable_runtime_launched)
    monkeypatch.setattr(app_module, "stop_runner", lambda: events.append("released"))
    monkeypatch.setattr(app_module, "stop_persistence", lambda: events.append("stopped"))

    # Act
    with (
        pytest.raises(RuntimeError, match="the start-up sweep failed"),
        TestClient(app_module.build_app()),
    ):
        pass

    # Assert
    assert events == ["released", "stopped"]


def test_a_failed_stop_after_a_failed_startup_keeps_the_startup_error_and_the_later_stops(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    # Arrange
    app_module = sys.modules["tz_ps_http.app"]
    events: list[str] = []

    def fail_after_the_durable_runtime_launched() -> None:
        raise RuntimeError("the start-up sweep failed")

    def fail_to_stop_the_runner() -> None:
        raise RuntimeError("DBOS did not stop")

    monkeypatch.setattr(app_module, "get_runner", fail_after_the_durable_runtime_launched)
    monkeypatch.setattr(app_module, "stop_runner", fail_to_stop_the_runner)
    monkeypatch.setattr(app_module, "stop_persistence", lambda: events.append("stopped"))
    monkeypatch.setattr(app_module, "stop_telemetry", lambda: events.append("flushed"))

    # Act
    with (
        pytest.raises(RuntimeError, match="the start-up sweep failed"),
        TestClient(app_module.build_app()),
    ):
        pass

    # Assert
    assert events == ["stopped", "flushed"]


def test_a_failed_stop_at_shutdown_stops_each_dependency_once(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    # Arrange
    app_module = sys.modules["tz_ps_http.app"]
    events: list[str] = []

    def fail_to_stop_the_runner() -> None:
        events.append("released")
        raise RuntimeError("DBOS did not stop")

    monkeypatch.setattr(app_module, "get_runner", lambda: None)
    monkeypatch.setattr(app_module, "stop_runner", fail_to_stop_the_runner)
    monkeypatch.setattr(app_module, "stop_persistence", lambda: events.append("stopped"))
    monkeypatch.setattr(app_module, "stop_telemetry", lambda: events.append("flushed"))

    # Act
    with (
        pytest.raises(RuntimeError, match="DBOS did not stop"),
        TestClient(app_module.build_app()),
    ):
        pass

    # Assert
    assert events == ["released", "stopped", "flushed"]


def test_the_runner_is_built_off_the_event_loop_thread(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    app_module = sys.modules["tz_ps_http.app"]
    loop_running: list[bool] = []
    monkeypatch.setattr(app_module, "get_runner", lambda: loop_running.append(_is_loop_running()))
    monkeypatch.setattr(app_module, "stop_runner", lambda: loop_running.append(_is_loop_running()))

    with TestClient(app_module.build_app()):
        pass

    # The DBOS calls the build makes refuse to run where a loop is running, which is
    # what the start-up sweep hits once a job is left pending.
    assert loop_running == [False, False]


def _is_loop_running() -> bool:
    try:
        asyncio.get_running_loop()
    except RuntimeError:
        return False
    return True


def test_warehouse_dependency_returns_the_shared_warehouse() -> None:
    assert get_warehouse_dependency() is get_warehouse()


def test_main_starts_uvicorn_on_the_configured_address_with_our_logging(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    run = MagicMock()
    monkeypatch.setattr("uvicorn.run", run)
    config_file = tmp_path / "config.json"
    config_file.write_text(
        json.dumps({"http_server": {"host": "0.0.0.0", "port": 9999}}), encoding="utf-8"
    )
    monkeypatch.setenv(ENV_VAR, str(config_file))
    clear_dependencies()

    entrypoint.main([])

    run.assert_called_once()
    assert run.call_args.kwargs == {
        "host": "0.0.0.0",
        "port": 9999,
        "log_config": None,
        "timeout_graceful_shutdown": None,
    }


def test_root_keeps_the_default_config_files_other_settings(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    # Arrange
    run = MagicMock()
    monkeypatch.setattr("uvicorn.run", run)
    (tmp_path / "config.json").write_text(
        json.dumps({"mcp": {"enabled": True}, "http_server": {"port": 9123}}), encoding="utf-8"
    )
    monkeypatch.setattr(dependencies, "DEFAULT_CONFIG_DIRECTORY", str(tmp_path))
    # setenv first, so teardown removes the variable main sets; delenv of an absent
    # variable records nothing to undo, and later tests would share this root.
    monkeypatch.setenv(ENV_VAR, "{}")
    monkeypatch.delenv(ENV_VAR)
    clear_dependencies()
    root = tmp_path / "checkout"

    # Act
    entrypoint.main(["--root", str(root)])

    # Assert
    assert run.call_args.args[0].state.serves_mcp is True
    assert run.call_args.kwargs["port"] == 9123
    assert get_config(StorageConfig).resolved_root_path == root.resolve()


@pytest.mark.parametrize(
    ("argv", "environment"),
    [
        (["--root", "checkout"], {ENV_VAR: "{}"}),
        (["--warehouse-url", "postgresql+asyncpg://localhost/unused"], {}),
    ],
    ids=["root-with-the-variable", "warehouse-url-without-root"],
)
def test_main_refuses_a_storage_flag_it_cannot_apply(
    monkeypatch: pytest.MonkeyPatch, argv: list[str], environment: dict[str, str]
) -> None:
    # Arrange
    monkeypatch.delenv(ENV_VAR, raising=False)
    for name, value in environment.items():
        monkeypatch.setenv(name, value)
    run = MagicMock()
    monkeypatch.setattr("uvicorn.run", run)

    # Act
    with pytest.raises(SystemExit) as exited:
        entrypoint.main(argv)

    # Assert
    assert exited.value.code == 2
    run.assert_not_called()


def test_main_bounds_shutdown_only_while_it_serves_mcp(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    # Arrange
    run = MagicMock()
    monkeypatch.setattr("uvicorn.run", run)
    config_file = tmp_path / "config.json"
    config_file.write_text(json.dumps({"mcp": {"enabled": True}}), encoding="utf-8")
    monkeypatch.setenv(ENV_VAR, str(config_file))
    clear_dependencies()

    # Act
    entrypoint.main([])

    # Assert
    assert run.call_args.kwargs["timeout_graceful_shutdown"] == GRACEFUL_SHUTDOWN_SECONDS


def test_main_serves_mcp_on_its_own_port_when_the_config_asks(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    # Arrange
    run = MagicMock()
    monkeypatch.setattr("uvicorn.run", run)
    config_file = tmp_path / "config.json"
    config_file.write_text(
        json.dumps(
            {
                "http_server": {"host": "0.0.0.0"},
                "mcp": {"enabled": True, "own_port": True, "own_host": "0.0.0.0"},
            }
        ),
        encoding="utf-8",
    )
    monkeypatch.setenv(ENV_VAR, str(config_file))
    clear_dependencies()

    # Act
    entrypoint.main([])

    # Assert
    app = run.call_args.args[0]
    assert run.call_args.kwargs["timeout_graceful_shutdown"] is None
    assert app.state.mcp_own_address == ("0.0.0.0", 8081)
    assert app.state.serves_mcp is True
    assert "/api/mcp" not in [getattr(route, "path", None) for route in app.routes]


def test_main_ignores_bare_host_and_port_env_vars(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    run = MagicMock()
    monkeypatch.setattr("uvicorn.run", run)
    config_file = tmp_path / "config.json"
    config_file.write_text(json.dumps({"http_server": {"port": 8081}}), encoding="utf-8")
    monkeypatch.setenv(ENV_VAR, str(config_file))
    monkeypatch.setenv("PORT", "9999")
    clear_dependencies()

    entrypoint.main([])

    assert run.call_args.kwargs["port"] == 8081


def test_main_serves_the_configured_allowed_origins(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    # Arrange
    run = MagicMock()
    monkeypatch.setattr("uvicorn.run", run)
    origin = "https://example.github.io"
    config_file = tmp_path / "config.json"
    config_file.write_text(
        json.dumps({"http_server": {"allowed_origins": [origin]}}), encoding="utf-8"
    )
    monkeypatch.setenv(ENV_VAR, str(config_file))
    clear_dependencies()

    # Act
    entrypoint.main([])

    # Assert
    served = TestClient(run.call_args.args[0])
    response = served.options(
        "/api/projects",
        headers={"Origin": origin, "Access-Control-Request-Method": "GET"},
    )
    assert response.headers["access-control-allow-origin"] == origin


def test_main_refuses_another_host_and_a_write_from_another_site(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    # Arrange
    run = MagicMock()
    monkeypatch.setattr("uvicorn.run", run)
    clear_dependencies()

    # Act
    entrypoint.main([])

    # Assert
    client = TestClient(run.call_args.args[0], base_url="http://127.0.0.1:8080")
    rebound = client.get("/api/projects", headers={"Host": "evil.example"})
    cross_site = client.post(
        "/api/projects", json={"name": "a"}, headers={"Origin": "https://evil.example"}
    )
    assert (rebound.status_code, cross_site.status_code) == (421, 403)
