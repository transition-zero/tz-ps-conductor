"""Tests for the JSON warehouse adapters' logging: activity at INFO/DEBUG,
and a WARNING record paired with every domain error they raise.
"""

from __future__ import annotations

import logging
from pathlib import Path

import pytest
from tz_ps_datawarehouse import (
    JsonNetworkWarehouse,
    JsonProjectWarehouse,
    LastVersionError,
    NetworkAlreadyExistsError,
    UnknownNetworkError,
    UnknownVersionError,
)
from tz_ps_models import NetworkModel, ProjectModel, VersionId

_NETWORK_LOGGER = "tz_ps_datawarehouse.adapters.outbound.json_network_warehouse"
_PROJECT_LOGGER = "tz_ps_datawarehouse.adapters.outbound.json_project_warehouse"


def _network(project: str = "acme", name: str = "baseline") -> NetworkModel:
    return NetworkModel(project_name=project, name=name, framework_name="pypsa")


def _project(name: str = "acme", description: str = "") -> ProjectModel:
    return ProjectModel(name=name, description=description)


@pytest.fixture(autouse=True)
def clear_registry(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr("tz_ps_models.framework._frameworks", {})


@pytest.fixture()
def network_warehouse(tmp_path: Path) -> JsonNetworkWarehouse:
    return JsonNetworkWarehouse(tmp_path)


@pytest.fixture()
def project_warehouse(
    tmp_path: Path, network_warehouse: JsonNetworkWarehouse
) -> JsonProjectWarehouse:
    return JsonProjectWarehouse(tmp_path, network_warehouse)


def _assert_warning_logged(caplog: pytest.LogCaptureFixture) -> None:
    assert any(record.levelno == logging.WARNING for record in caplog.records)


class TestNetworkActivityLogging:
    def test_insert_logs_info(
        self, caplog: pytest.LogCaptureFixture, network_warehouse: JsonNetworkWarehouse
    ) -> None:
        with caplog.at_level(logging.INFO, logger=_NETWORK_LOGGER):
            network_warehouse._insert(_network(), title="v1")
        assert any(
            record.levelno == logging.INFO and "created network" in record.message
            for record in caplog.records
        )

    def test_update_logs_info(
        self, caplog: pytest.LogCaptureFixture, network_warehouse: JsonNetworkWarehouse
    ) -> None:
        network_warehouse._insert(_network(), title="v1")
        with caplog.at_level(logging.INFO, logger=_NETWORK_LOGGER):
            network_warehouse.update(_network(), title="v2")
        assert any(
            record.levelno == logging.INFO and "updated network" in record.message
            for record in caplog.records
        )

    def test_delete_logs_info(
        self, caplog: pytest.LogCaptureFixture, network_warehouse: JsonNetworkWarehouse
    ) -> None:
        network_warehouse._insert(_network(), title="v1")
        with caplog.at_level(logging.INFO, logger=_NETWORK_LOGGER):
            network_warehouse.delete(_network().network_key)
        assert any(
            record.levelno == logging.INFO and "deleted network" in record.message
            for record in caplog.records
        )

    def test_get_logs_debug(
        self, caplog: pytest.LogCaptureFixture, network_warehouse: JsonNetworkWarehouse
    ) -> None:
        network_warehouse._insert(_network(), title="v1")
        with caplog.at_level(logging.DEBUG, logger=_NETWORK_LOGGER):
            network_warehouse.get(_network().network_key)
        assert any(
            record.levelno == logging.DEBUG and "read network" in record.message
            for record in caplog.records
        )

    def test_diff_logs_debug(
        self, caplog: pytest.LogCaptureFixture, network_warehouse: JsonNetworkWarehouse
    ) -> None:
        network_warehouse._insert(_network(), title="v1")
        with caplog.at_level(logging.DEBUG, logger=_NETWORK_LOGGER):
            network_warehouse.diff(_network())
        assert any(
            record.levelno == logging.DEBUG and "diffed network" in record.message
            for record in caplog.records
        )

    def test_exists_logs_debug(
        self, caplog: pytest.LogCaptureFixture, network_warehouse: JsonNetworkWarehouse
    ) -> None:
        with caplog.at_level(logging.DEBUG, logger=_NETWORK_LOGGER):
            network_warehouse.exists(_network().network_key)
        assert any(
            record.levelno == logging.DEBUG and "exists check" in record.message
            for record in caplog.records
        )

    def test_get_history_logs_debug(
        self, caplog: pytest.LogCaptureFixture, network_warehouse: JsonNetworkWarehouse
    ) -> None:
        network_warehouse._insert(_network(), title="v1")
        with caplog.at_level(logging.DEBUG, logger=_NETWORK_LOGGER):
            network_warehouse.get_history(_network().network_key)
        assert any(
            record.levelno == logging.DEBUG and "read history" in record.message
            for record in caplog.records
        )

    def test_list_logs_debug(
        self, caplog: pytest.LogCaptureFixture, network_warehouse: JsonNetworkWarehouse
    ) -> None:
        with caplog.at_level(logging.DEBUG, logger=_NETWORK_LOGGER):
            network_warehouse.list()
        assert any(
            record.levelno == logging.DEBUG and "listed networks" in record.message
            for record in caplog.records
        )


class TestNetworkErrorLogging:
    def test_insert_twice_logs_warning(
        self, caplog: pytest.LogCaptureFixture, network_warehouse: JsonNetworkWarehouse
    ) -> None:
        network_warehouse._insert(_network(), title="v1")
        with caplog.at_level(logging.WARNING, logger=_NETWORK_LOGGER), pytest.raises(
            NetworkAlreadyExistsError
        ):
            network_warehouse._insert(_network(), title="v1")
        _assert_warning_logged(caplog)

    def test_update_unknown_network_logs_warning(
        self, caplog: pytest.LogCaptureFixture, network_warehouse: JsonNetworkWarehouse
    ) -> None:
        with caplog.at_level(logging.WARNING, logger=_NETWORK_LOGGER), pytest.raises(
            UnknownNetworkError
        ):
            network_warehouse.update(_network(), title="v2")
        _assert_warning_logged(caplog)

    def test_update_unknown_parent_version_logs_warning(
        self, caplog: pytest.LogCaptureFixture, network_warehouse: JsonNetworkWarehouse
    ) -> None:
        network_warehouse._insert(_network(), title="v1")
        with caplog.at_level(logging.WARNING, logger=_NETWORK_LOGGER), pytest.raises(
            UnknownVersionError
        ):
            network_warehouse.update(
                _network(), title="v2", parent_version_id=VersionId("nope")
            )
        _assert_warning_logged(caplog)

    def test_get_unknown_network_logs_warning(
        self, caplog: pytest.LogCaptureFixture, network_warehouse: JsonNetworkWarehouse
    ) -> None:
        with caplog.at_level(logging.WARNING, logger=_NETWORK_LOGGER), pytest.raises(
            UnknownNetworkError
        ):
            network_warehouse.get(_network().network_key)
        _assert_warning_logged(caplog)

    def test_get_unknown_version_logs_warning(
        self, caplog: pytest.LogCaptureFixture, network_warehouse: JsonNetworkWarehouse
    ) -> None:
        network_warehouse._insert(_network(), title="v1")
        with caplog.at_level(logging.WARNING, logger=_NETWORK_LOGGER), pytest.raises(
            UnknownVersionError
        ):
            network_warehouse.get(_network().network_key, version_id=VersionId("nope"))
        _assert_warning_logged(caplog)

    def test_delete_unknown_network_logs_warning(
        self, caplog: pytest.LogCaptureFixture, network_warehouse: JsonNetworkWarehouse
    ) -> None:
        with caplog.at_level(logging.WARNING, logger=_NETWORK_LOGGER), pytest.raises(
            UnknownNetworkError
        ):
            network_warehouse.delete(_network().network_key)
        _assert_warning_logged(caplog)

    def test_delete_version_unknown_network_logs_warning(
        self, caplog: pytest.LogCaptureFixture, network_warehouse: JsonNetworkWarehouse
    ) -> None:
        with caplog.at_level(logging.WARNING, logger=_NETWORK_LOGGER), pytest.raises(
            UnknownNetworkError
        ):
            network_warehouse.delete_version(_network().network_key, VersionId("nope"))
        _assert_warning_logged(caplog)

    def test_delete_version_unknown_version_logs_warning(
        self, caplog: pytest.LogCaptureFixture, network_warehouse: JsonNetworkWarehouse
    ) -> None:
        network_warehouse._insert(_network(), title="v1")
        with caplog.at_level(logging.WARNING, logger=_NETWORK_LOGGER), pytest.raises(
            UnknownVersionError
        ):
            network_warehouse.delete_version(_network().network_key, VersionId("nope"))
        _assert_warning_logged(caplog)

    def test_delete_version_last_version_logs_warning(
        self, caplog: pytest.LogCaptureFixture, network_warehouse: JsonNetworkWarehouse
    ) -> None:
        info = network_warehouse._insert(_network(), title="v1")
        with caplog.at_level(logging.WARNING, logger=_NETWORK_LOGGER), pytest.raises(
            LastVersionError
        ):
            network_warehouse.delete_version(_network().network_key, info.version_id)
        _assert_warning_logged(caplog)

    def test_get_history_unknown_network_logs_warning(
        self, caplog: pytest.LogCaptureFixture, network_warehouse: JsonNetworkWarehouse
    ) -> None:
        with caplog.at_level(logging.WARNING, logger=_NETWORK_LOGGER), pytest.raises(
            UnknownNetworkError
        ):
            network_warehouse.get_history(_network().network_key)
        _assert_warning_logged(caplog)
