"""Tests for TZ_PS_COMPOSER_CONFIG resolution."""

from __future__ import annotations

import json
import logging
import logging.handlers
from pathlib import Path

import pytest
from tz_ps_models import NetworkKey, NetworkModel, ProjectModel

from tz_ps_composer.warehouse import InvalidWarehouseConfigError, _resolve_root, warehouse

_ENV_VAR = "TZ_PS_COMPOSER_CONFIG"


class TestResolveRoot:
    def test_defaults_to_a_home_directory_subfolder(self, monkeypatch: pytest.MonkeyPatch) -> None:
        monkeypatch.delenv(_ENV_VAR, raising=False)
        assert _resolve_root() == Path.home() / "tz_ps_composer"

    def test_reads_a_json_object_directly(
        self, monkeypatch: pytest.MonkeyPatch, tmp_path: Path
    ) -> None:
        monkeypatch.setenv(
            _ENV_VAR, json.dumps({"warehouse": "JSON", "root_path": str(tmp_path / "data")})
        )
        assert _resolve_root() == tmp_path / "data"

    def test_reads_a_path_to_a_json_file(
        self, monkeypatch: pytest.MonkeyPatch, tmp_path: Path
    ) -> None:
        config_file = tmp_path / "config.json"
        config_file.write_text(
            json.dumps({"warehouse": "JSON", "root_path": str(tmp_path / "data")})
        )
        monkeypatch.setenv(_ENV_VAR, str(config_file))
        assert _resolve_root() == tmp_path / "data"

    def test_expands_a_tilde_in_root_path(self, monkeypatch: pytest.MonkeyPatch) -> None:
        monkeypatch.setenv(
            _ENV_VAR, json.dumps({"warehouse": "JSON", "root_path": "~/tz_ps_composer_test"})
        )
        assert _resolve_root() == Path.home() / "tz_ps_composer_test"

    def test_rejects_a_value_that_is_neither_json_nor_a_readable_path(
        self, monkeypatch: pytest.MonkeyPatch
    ) -> None:
        monkeypatch.setenv(_ENV_VAR, "not json and not a real path /nope")
        with pytest.raises(InvalidWarehouseConfigError):
            _resolve_root()

    def test_rejects_a_file_that_does_not_contain_valid_json(
        self, monkeypatch: pytest.MonkeyPatch, tmp_path: Path
    ) -> None:
        config_file = tmp_path / "config.json"
        config_file.write_text("not valid json")
        monkeypatch.setenv(_ENV_VAR, str(config_file))
        with pytest.raises(InvalidWarehouseConfigError):
            _resolve_root()

    def test_rejects_an_unknown_warehouse_type(
        self, monkeypatch: pytest.MonkeyPatch, tmp_path: Path
    ) -> None:
        monkeypatch.setenv(_ENV_VAR, json.dumps({"warehouse": "GIT", "root_path": str(tmp_path)}))
        with pytest.raises(InvalidWarehouseConfigError):
            _resolve_root()

    def test_rejects_a_missing_root_path(self, monkeypatch: pytest.MonkeyPatch) -> None:
        monkeypatch.setenv(_ENV_VAR, json.dumps({"warehouse": "JSON"}))
        with pytest.raises(InvalidWarehouseConfigError):
            _resolve_root()

    def test_rejects_an_unknown_extra_key(
        self, monkeypatch: pytest.MonkeyPatch, tmp_path: Path
    ) -> None:
        monkeypatch.setenv(
            _ENV_VAR,
            json.dumps({"warehouse": "JSON", "root_path": str(tmp_path), "extra": "nope"}),
        )
        with pytest.raises(InvalidWarehouseConfigError):
            _resolve_root()


class TestComposerWarehouse:
    def test_networks_is_rooted_at_the_resolved_path(
        self, monkeypatch: pytest.MonkeyPatch, tmp_path: Path
    ) -> None:
        monkeypatch.setenv(_ENV_VAR, json.dumps({"warehouse": "JSON", "root_path": str(tmp_path)}))
        assert warehouse.networks.list() == []

    def test_projects_is_rooted_at_the_resolved_path(
        self, monkeypatch: pytest.MonkeyPatch, tmp_path: Path
    ) -> None:
        monkeypatch.setenv(_ENV_VAR, json.dumps({"warehouse": "JSON", "root_path": str(tmp_path)}))
        assert warehouse.projects.list() == []

    def test_projects_and_networks_share_the_same_root(
        self, monkeypatch: pytest.MonkeyPatch, tmp_path: Path
    ) -> None:
        # A project created via warehouse.projects must be visible to
        # warehouse.networks, proving both properties resolve to the same
        # root rather than two independent ones.
        monkeypatch.setenv(_ENV_VAR, json.dumps({"warehouse": "JSON", "root_path": str(tmp_path)}))
        warehouse.projects.create(ProjectModel(name="acme"))
        warehouse.projects.add_network(
            NetworkModel(project_name="acme", name="baseline", framework_name="acme-fw"),
            title="v1",
        )
        assert warehouse.networks.exists(NetworkKey(project="acme", name="baseline"))

    def test_reflects_env_var_changes_immediately(
        self, monkeypatch: pytest.MonkeyPatch, tmp_path: Path
    ) -> None:
        first_root = tmp_path / "first"
        second_root = tmp_path / "second"
        monkeypatch.setenv(
            _ENV_VAR, json.dumps({"warehouse": "JSON", "root_path": str(first_root)})
        )
        warehouse.projects.create(ProjectModel(name="acme"))
        monkeypatch.setenv(
            _ENV_VAR, json.dumps({"warehouse": "JSON", "root_path": str(second_root)})
        )
        assert warehouse.projects.list() == []


class TestLoggingConfig:
    def test_defaults_to_warning_console_only(
        self, monkeypatch: pytest.MonkeyPatch, tmp_path: Path
    ) -> None:
        monkeypatch.setenv(_ENV_VAR, json.dumps({"warehouse": "JSON", "root_path": str(tmp_path)}))
        _resolve_root()
        handler = logging.getLogger("tz_ps_datawarehouse").handlers[0]
        assert handler.level == logging.WARNING

    def test_console_level_is_overridable(
        self, monkeypatch: pytest.MonkeyPatch, tmp_path: Path
    ) -> None:
        monkeypatch.setenv(
            _ENV_VAR,
            json.dumps(
                {
                    "warehouse": "JSON",
                    "root_path": str(tmp_path),
                    "logging": {"console_level": "INFO"},
                }
            ),
        )
        _resolve_root()
        handler = logging.getLogger("tz_ps_datawarehouse").handlers[0]
        assert handler.level == logging.INFO

    def test_file_logging_defaults_to_info(
        self, monkeypatch: pytest.MonkeyPatch, tmp_path: Path
    ) -> None:
        log_path = tmp_path / "logs" / "warehouse.log"
        monkeypatch.setenv(
            _ENV_VAR,
            json.dumps(
                {
                    "warehouse": "JSON",
                    "root_path": str(tmp_path),
                    "logging": {"file": {"path": str(log_path)}},
                }
            ),
        )
        _resolve_root()
        file_handlers = [
            h
            for h in logging.getLogger("tz_ps_datawarehouse").handlers
            if isinstance(h, logging.handlers.TimedRotatingFileHandler)
        ]
        assert len(file_handlers) == 1
        assert file_handlers[0].level == logging.INFO
        assert log_path.parent.is_dir()

    def test_rejects_an_invalid_level(
        self, monkeypatch: pytest.MonkeyPatch, tmp_path: Path
    ) -> None:
        monkeypatch.setenv(
            _ENV_VAR,
            json.dumps(
                {
                    "warehouse": "JSON",
                    "root_path": str(tmp_path),
                    "logging": {"console_level": "LOUD"},
                }
            ),
        )
        with pytest.raises(InvalidWarehouseConfigError):
            _resolve_root()

    def test_rejects_an_unknown_extra_key_under_logging(
        self, monkeypatch: pytest.MonkeyPatch, tmp_path: Path
    ) -> None:
        monkeypatch.setenv(
            _ENV_VAR,
            json.dumps(
                {"warehouse": "JSON", "root_path": str(tmp_path), "logging": {"extra": "nope"}}
            ),
        )
        with pytest.raises(InvalidWarehouseConfigError):
            _resolve_root()

    def test_reconfigures_when_the_config_changes(
        self, monkeypatch: pytest.MonkeyPatch, tmp_path: Path
    ) -> None:
        monkeypatch.setenv(_ENV_VAR, json.dumps({"warehouse": "JSON", "root_path": str(tmp_path)}))
        _resolve_root()
        first_handler = logging.getLogger("tz_ps_datawarehouse").handlers[0]

        monkeypatch.setenv(
            _ENV_VAR,
            json.dumps(
                {
                    "warehouse": "JSON",
                    "root_path": str(tmp_path),
                    "logging": {"console_level": "DEBUG"},
                }
            ),
        )
        _resolve_root()
        handlers = logging.getLogger("tz_ps_datawarehouse").handlers
        assert len(handlers) == 1
        assert handlers[0] is not first_handler
        assert handlers[0].level == logging.DEBUG

    def test_repeated_access_with_unchanged_config_does_not_duplicate_handlers(
        self, monkeypatch: pytest.MonkeyPatch, tmp_path: Path
    ) -> None:
        monkeypatch.setenv(_ENV_VAR, json.dumps({"warehouse": "JSON", "root_path": str(tmp_path)}))
        _ = warehouse.networks
        _ = warehouse.projects
        _ = warehouse.networks
        assert len(logging.getLogger("tz_ps_datawarehouse").handlers) == 1
