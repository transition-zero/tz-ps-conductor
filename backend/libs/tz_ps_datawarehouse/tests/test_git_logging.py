"""Logging coverage for the git-backed warehouse adapters: representative
INFO/DEBUG/WARNING spot-checks, plus a static guard that no `raise` of a
domain error in either module bypasses raise_logged (which is what
actually guarantees the WARNING - see the JSON-warehouse-logging feature's
own tests for raise_logged's own behavior).
"""

from __future__ import annotations

import inspect
import logging
import re
import types
from pathlib import Path

import pytest
from tz_ps_datawarehouse import (
    LastVersionError,
    NetworkAlreadyExistsError,
    NetworkNotFoundError,
    ProjectAlreadyExistsError,
    ProjectHasNetworksError,
    ProjectNotFoundError,
    VersionHasDerivedVersionsError,
    VersionNotFoundError,
)
from tz_ps_datawarehouse.adapters.outbound.git_document_store import (
    git_json_network_warehouse,
    git_json_project_warehouse,
)
from tz_ps_datawarehouse.adapters.outbound.git_document_store.git_json_network_warehouse import (
    GitJsonNetworkWarehouse,
)
from tz_ps_datawarehouse.adapters.outbound.git_document_store.git_json_project_warehouse import (
    GitJsonProjectWarehouse,
)
from tz_ps_datawarehouse.errors import GitNotInstalledError
from tz_ps_models import NetworkKey, NetworkModel, ProjectModel, VersionId

_NETWORK_LOGGER = (
    "tz_ps_datawarehouse.adapters.outbound.git_document_store.git_json_network_warehouse"
)
_PROJECT_LOGGER = (
    "tz_ps_datawarehouse.adapters.outbound.git_document_store.git_json_project_warehouse"
)


KEY = NetworkKey(project="acme", name="baseline")


def _network(project: str = "acme", name: str = "baseline") -> NetworkModel:
    return NetworkModel(project_name=project, name=name, framework_name="pypsa")


def _project(name: str = "acme") -> ProjectModel:
    return ProjectModel(name=name)


@pytest.fixture(autouse=True)
def clear_registry(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr("tz_ps_models.framework._frameworks", {})


@pytest.fixture()
def network_warehouse(tmp_path: Path) -> GitJsonNetworkWarehouse:
    return GitJsonNetworkWarehouse(tmp_path)


@pytest.fixture()
def project_warehouse(
    tmp_path: Path, network_warehouse: GitJsonNetworkWarehouse
) -> GitJsonProjectWarehouse:
    return GitJsonProjectWarehouse(tmp_path, network_warehouse)


def _assert_warning_logged(caplog: pytest.LogCaptureFixture) -> None:
    assert any(record.levelno == logging.WARNING for record in caplog.records)


class TestNetworkActivityLogging:
    def test_insert_logs_info(
        self, caplog: pytest.LogCaptureFixture, network_warehouse: GitJsonNetworkWarehouse
    ) -> None:
        with caplog.at_level(logging.INFO, logger=_NETWORK_LOGGER):
            network_warehouse._create_the_first_version(_network(), title="v1")
        assert any(
            record.levelno == logging.INFO and "created network" in record.message
            for record in caplog.records
        )

    def test_get_logs_debug(
        self, caplog: pytest.LogCaptureFixture, network_warehouse: GitJsonNetworkWarehouse
    ) -> None:
        network_warehouse._create_the_first_version(_network(), title="v1")
        with caplog.at_level(logging.DEBUG, logger=_NETWORK_LOGGER):
            network_warehouse.get_version(_network().network_key)
        assert any(
            record.levelno == logging.DEBUG and "read network" in record.message
            for record in caplog.records
        )


class TestNetworkErrorLogging:
    def test_insert_twice_logs_warning(
        self, caplog: pytest.LogCaptureFixture, network_warehouse: GitJsonNetworkWarehouse
    ) -> None:
        network_warehouse._create_the_first_version(_network(), title="v1")
        with (
            caplog.at_level(logging.WARNING, logger=_NETWORK_LOGGER),
            pytest.raises(NetworkAlreadyExistsError),
        ):
            network_warehouse._create_the_first_version(_network(), title="v1")
        _assert_warning_logged(caplog)

    def test_get_unknown_network_logs_warning(
        self, caplog: pytest.LogCaptureFixture, network_warehouse: GitJsonNetworkWarehouse
    ) -> None:
        with (
            caplog.at_level(logging.WARNING, logger=_NETWORK_LOGGER),
            pytest.raises(NetworkNotFoundError),
        ):
            network_warehouse.get_version(_network().network_key)
        _assert_warning_logged(caplog)

    def test_update_unknown_version_logs_warning(
        self, caplog: pytest.LogCaptureFixture, network_warehouse: GitJsonNetworkWarehouse
    ) -> None:
        network_warehouse._create_the_first_version(_network(), title="v1")
        with (
            caplog.at_level(logging.WARNING, logger=_NETWORK_LOGGER),
            pytest.raises(VersionNotFoundError),
        ):
            network_warehouse.update(KEY, _network(), "v2", parent_version_id=VersionId("nope"))
        _assert_warning_logged(caplog)

    def test_delete_version_last_version_logs_warning(
        self, caplog: pytest.LogCaptureFixture, network_warehouse: GitJsonNetworkWarehouse
    ) -> None:
        v1 = network_warehouse._create_the_first_version(_network(), title="v1")
        with (
            caplog.at_level(logging.WARNING, logger=_NETWORK_LOGGER),
            pytest.raises(LastVersionError),
        ):
            network_warehouse.delete_version(_network().network_key, v1.version_id)
        _assert_warning_logged(caplog)

    def test_delete_version_has_derived_versions_logs_warning(
        self, caplog: pytest.LogCaptureFixture, network_warehouse: GitJsonNetworkWarehouse
    ) -> None:
        v1 = network_warehouse._create_the_first_version(_network(), title="v1")
        network_warehouse.update(KEY, _network(), "v2")
        with (
            caplog.at_level(logging.WARNING, logger=_NETWORK_LOGGER),
            pytest.raises(VersionHasDerivedVersionsError),
        ):
            network_warehouse.delete_version(_network().network_key, v1.version_id)
        _assert_warning_logged(caplog)


class TestProjectActivityLogging:
    def test_create_logs_info(
        self, caplog: pytest.LogCaptureFixture, project_warehouse: GitJsonProjectWarehouse
    ) -> None:
        with caplog.at_level(logging.INFO, logger=_PROJECT_LOGGER):
            project_warehouse.create(_project())
        assert any(
            record.levelno == logging.INFO and "created project" in record.message
            for record in caplog.records
        )

    def test_get_logs_debug(
        self, caplog: pytest.LogCaptureFixture, project_warehouse: GitJsonProjectWarehouse
    ) -> None:
        project_warehouse.create(_project())
        with caplog.at_level(logging.DEBUG, logger=_PROJECT_LOGGER):
            project_warehouse.get("acme")
        assert any(
            record.levelno == logging.DEBUG and "read project" in record.message
            for record in caplog.records
        )


class TestProjectErrorLogging:
    def test_create_twice_logs_warning(
        self, caplog: pytest.LogCaptureFixture, project_warehouse: GitJsonProjectWarehouse
    ) -> None:
        project_warehouse.create(_project())
        with (
            caplog.at_level(logging.WARNING, logger=_PROJECT_LOGGER),
            pytest.raises(ProjectAlreadyExistsError),
        ):
            project_warehouse.create(_project())
        _assert_warning_logged(caplog)

    def test_delete_unknown_project_logs_warning(
        self, caplog: pytest.LogCaptureFixture, project_warehouse: GitJsonProjectWarehouse
    ) -> None:
        with (
            caplog.at_level(logging.WARNING, logger=_PROJECT_LOGGER),
            pytest.raises(ProjectNotFoundError),
        ):
            project_warehouse.delete("acme")
        _assert_warning_logged(caplog)

    def test_delete_with_networks_logs_warning(
        self,
        caplog: pytest.LogCaptureFixture,
        project_warehouse: GitJsonProjectWarehouse,
        network_warehouse: GitJsonNetworkWarehouse,
    ) -> None:
        project_warehouse.create(_project())
        network_warehouse.add(_network(), "v1")
        with (
            caplog.at_level(logging.WARNING, logger=_PROJECT_LOGGER),
            pytest.raises(ProjectHasNetworksError),
        ):
            project_warehouse.delete("acme")
        _assert_warning_logged(caplog)


class TestGitNotInstalledLogsWarning:
    def test_construction_logs_warning_when_git_is_missing(
        self, tmp_path: Path, caplog: pytest.LogCaptureFixture, monkeypatch: pytest.MonkeyPatch
    ) -> None:
        import shutil as shutil_module

        from tz_ps_datawarehouse.adapters.outbound.git_document_store import _git

        monkeypatch.setattr(shutil_module, "which", lambda _name: None)
        with (
            caplog.at_level(logging.WARNING, logger=_git.__name__),
            pytest.raises(GitNotInstalledError),
        ):
            GitJsonNetworkWarehouse(tmp_path)
        _assert_warning_logged(caplog)


class TestNoBareRaises:
    """Every domain-error raise in these modules must go through
    raise_logged, not a bare `raise` - otherwise it silently loses its
    WARNING log, and the caplog spot-checks above wouldn't catch a
    regression in a raise site they don't happen to exercise."""

    # A builtin carries no WARNING to lose and never reaches a transport, so the
    # rule this checks does not reach one.
    _NOT_A_DOMAIN_ERROR = frozenset({"NotImplementedError", "_PendingRenameError"})

    @pytest.mark.parametrize("module", [git_json_network_warehouse, git_json_project_warehouse])
    def test_no_bare_domain_error_raises(self, module: types.ModuleType) -> None:
        source = inspect.getsource(module)
        raised = re.findall(r"^\s*raise (\w+Error)\(", source, re.MULTILINE)
        bare_raises = [name for name in raised if name not in self._NOT_A_DOMAIN_ERROR]
        assert bare_raises == []
