"""Adapter logging: activity at INFO/DEBUG, and a WARNING record paired with every
domain error raised.
"""

from __future__ import annotations

import logging
from pathlib import Path

import pytest
from sqlalchemy.exc import ArgumentError, NoSuchModuleError
from tz_ps_datawarehouse import (
    JobStore,
    JsonNetworkWarehouse,
    JsonProjectWarehouse,
    LastVersionError,
    NetworkAlreadyExistsError,
    ProjectAlreadyExistsError,
    ProjectHasNetworksError,
    UnknownJobError,
    UnknownNetworkError,
    UnknownProjectError,
    UnknownVersionError,
    VersionConflictError,
)
from tz_ps_datawarehouse._logging import log_and_raise
from tz_ps_datawarehouse.adapters.outbound._sqlite_engine import UnusableSqliteUrlError
from tz_ps_datawarehouse.adapters.outbound.sqlite_job_store import SqliteJobStore
from tz_ps_models import (
    FailureReason,
    JobId,
    NetworkModel,
    Outcome,
    ProjectModel,
    ResultRef,
    VersionId,
)

_NETWORK_LOGGER = "tz_ps_datawarehouse.adapters.outbound.json_network_warehouse"
_PROJECT_LOGGER = "tz_ps_datawarehouse.adapters.outbound.json_project_warehouse"
_JOB_STORE_LOGGER = "tz_ps_datawarehouse.adapters.outbound.sqlite_job_store"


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
            network_warehouse.get_version(_network().network_key)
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
        with (
            caplog.at_level(logging.WARNING, logger=_NETWORK_LOGGER),
            pytest.raises(NetworkAlreadyExistsError),
        ):
            network_warehouse._insert(_network(), title="v1")
        _assert_warning_logged(caplog)

    def test_update_unknown_network_logs_warning(
        self, caplog: pytest.LogCaptureFixture, network_warehouse: JsonNetworkWarehouse
    ) -> None:
        with (
            caplog.at_level(logging.WARNING, logger=_NETWORK_LOGGER),
            pytest.raises(UnknownNetworkError),
        ):
            network_warehouse.update(_network(), title="v2")
        _assert_warning_logged(caplog)

    def test_update_unknown_parent_version_logs_warning(
        self, caplog: pytest.LogCaptureFixture, network_warehouse: JsonNetworkWarehouse
    ) -> None:
        network_warehouse._insert(_network(), title="v1")
        with (
            caplog.at_level(logging.WARNING, logger=_NETWORK_LOGGER),
            pytest.raises(VersionConflictError),
        ):
            network_warehouse.update(_network(), title="v2", parent_version_id=VersionId("nope"))
        _assert_warning_logged(caplog)

    def test_get_unknown_network_logs_warning(
        self, caplog: pytest.LogCaptureFixture, network_warehouse: JsonNetworkWarehouse
    ) -> None:
        with (
            caplog.at_level(logging.WARNING, logger=_NETWORK_LOGGER),
            pytest.raises(UnknownNetworkError),
        ):
            network_warehouse.get_version(_network().network_key)
        _assert_warning_logged(caplog)

    def test_get_unknown_version_logs_warning(
        self, caplog: pytest.LogCaptureFixture, network_warehouse: JsonNetworkWarehouse
    ) -> None:
        network_warehouse._insert(_network(), title="v1")
        with (
            caplog.at_level(logging.WARNING, logger=_NETWORK_LOGGER),
            pytest.raises(UnknownVersionError),
        ):
            network_warehouse.get_version(_network().network_key, version_id=VersionId("nope"))
        _assert_warning_logged(caplog)

    def test_delete_unknown_network_logs_warning(
        self, caplog: pytest.LogCaptureFixture, network_warehouse: JsonNetworkWarehouse
    ) -> None:
        with (
            caplog.at_level(logging.WARNING, logger=_NETWORK_LOGGER),
            pytest.raises(UnknownNetworkError),
        ):
            network_warehouse.delete(_network().network_key)
        _assert_warning_logged(caplog)

    def test_delete_version_unknown_network_logs_warning(
        self, caplog: pytest.LogCaptureFixture, network_warehouse: JsonNetworkWarehouse
    ) -> None:
        with (
            caplog.at_level(logging.WARNING, logger=_NETWORK_LOGGER),
            pytest.raises(UnknownNetworkError),
        ):
            network_warehouse.delete_version(_network().network_key, VersionId("nope"))
        _assert_warning_logged(caplog)

    def test_delete_version_unknown_version_logs_warning(
        self, caplog: pytest.LogCaptureFixture, network_warehouse: JsonNetworkWarehouse
    ) -> None:
        network_warehouse._insert(_network(), title="v1")
        with (
            caplog.at_level(logging.WARNING, logger=_NETWORK_LOGGER),
            pytest.raises(UnknownVersionError),
        ):
            network_warehouse.delete_version(_network().network_key, VersionId("nope"))
        _assert_warning_logged(caplog)

    def test_delete_version_last_version_logs_warning(
        self, caplog: pytest.LogCaptureFixture, network_warehouse: JsonNetworkWarehouse
    ) -> None:
        info = network_warehouse._insert(_network(), title="v1")
        with (
            caplog.at_level(logging.WARNING, logger=_NETWORK_LOGGER),
            pytest.raises(LastVersionError),
        ):
            network_warehouse.delete_version(_network().network_key, info.version_id)
        _assert_warning_logged(caplog)

    def test_get_history_unknown_network_logs_warning(
        self, caplog: pytest.LogCaptureFixture, network_warehouse: JsonNetworkWarehouse
    ) -> None:
        with (
            caplog.at_level(logging.WARNING, logger=_NETWORK_LOGGER),
            pytest.raises(UnknownNetworkError),
        ):
            network_warehouse.get_history(_network().network_key)
        _assert_warning_logged(caplog)


class TestProjectActivityLogging:
    def test_create_logs_info(
        self, caplog: pytest.LogCaptureFixture, project_warehouse: JsonProjectWarehouse
    ) -> None:
        with caplog.at_level(logging.INFO, logger=_PROJECT_LOGGER):
            project_warehouse.create(_project())
        assert any(
            record.levelno == logging.INFO and "created project" in record.message
            for record in caplog.records
        )

    def test_update_logs_info(
        self, caplog: pytest.LogCaptureFixture, project_warehouse: JsonProjectWarehouse
    ) -> None:
        project_warehouse.create(_project())
        with caplog.at_level(logging.INFO, logger=_PROJECT_LOGGER):
            project_warehouse.update(_project(description="updated"))
        assert any(
            record.levelno == logging.INFO and "updated project" in record.message
            for record in caplog.records
        )

    def test_delete_logs_info(
        self, caplog: pytest.LogCaptureFixture, project_warehouse: JsonProjectWarehouse
    ) -> None:
        project_warehouse.create(_project())
        with caplog.at_level(logging.INFO, logger=_PROJECT_LOGGER):
            project_warehouse.delete("acme")
        assert any(
            record.levelno == logging.INFO and "deleted project" in record.message
            for record in caplog.records
        )

    def test_get_materializing_unassigned_logs_info(
        self, caplog: pytest.LogCaptureFixture, project_warehouse: JsonProjectWarehouse
    ) -> None:
        with caplog.at_level(logging.INFO, logger=_PROJECT_LOGGER):
            project_warehouse.get("")
        assert any(
            record.levelno == logging.INFO and "materialized" in record.message
            for record in caplog.records
        )

    def test_get_logs_debug(
        self, caplog: pytest.LogCaptureFixture, project_warehouse: JsonProjectWarehouse
    ) -> None:
        project_warehouse.create(_project())
        with caplog.at_level(logging.DEBUG, logger=_PROJECT_LOGGER):
            project_warehouse.get("acme")
        assert any(
            record.levelno == logging.DEBUG and "read project" in record.message
            for record in caplog.records
        )

    def test_exists_logs_debug(
        self, caplog: pytest.LogCaptureFixture, project_warehouse: JsonProjectWarehouse
    ) -> None:
        with caplog.at_level(logging.DEBUG, logger=_PROJECT_LOGGER):
            project_warehouse.exists("acme")
        assert any(
            record.levelno == logging.DEBUG and "exists check" in record.message
            for record in caplog.records
        )

    def test_list_networks_logs_debug(
        self, caplog: pytest.LogCaptureFixture, project_warehouse: JsonProjectWarehouse
    ) -> None:
        # list_networks() delegates to JsonNetworkWarehouse.list(), which does the
        # DEBUG logging (see TestNetworkActivityLogging.test_list_logs_debug) - no
        # separate log call in JsonProjectWarehouse itself, so this asserts on the
        # delegated network logger rather than _PROJECT_LOGGER.
        project_warehouse.create(_project())
        with caplog.at_level(logging.DEBUG, logger=_NETWORK_LOGGER):
            project_warehouse.list_networks("acme")
        assert any(
            record.levelno == logging.DEBUG and "listed networks" in record.message
            for record in caplog.records
        )

    def test_list_logs_debug(
        self, caplog: pytest.LogCaptureFixture, project_warehouse: JsonProjectWarehouse
    ) -> None:
        with caplog.at_level(logging.DEBUG, logger=_PROJECT_LOGGER):
            project_warehouse.list()
        assert any(
            record.levelno == logging.DEBUG and "listed projects" in record.message
            for record in caplog.records
        )


class TestProjectErrorLogging:
    def test_create_twice_logs_warning(
        self, caplog: pytest.LogCaptureFixture, project_warehouse: JsonProjectWarehouse
    ) -> None:
        project_warehouse.create(_project())
        with (
            caplog.at_level(logging.WARNING, logger=_PROJECT_LOGGER),
            pytest.raises(ProjectAlreadyExistsError),
        ):
            project_warehouse.create(_project())
        _assert_warning_logged(caplog)

    def test_update_unknown_project_logs_warning(
        self, caplog: pytest.LogCaptureFixture, project_warehouse: JsonProjectWarehouse
    ) -> None:
        with (
            caplog.at_level(logging.WARNING, logger=_PROJECT_LOGGER),
            pytest.raises(UnknownProjectError),
        ):
            project_warehouse.update(_project())
        _assert_warning_logged(caplog)

    def test_delete_unknown_project_logs_warning(
        self, caplog: pytest.LogCaptureFixture, project_warehouse: JsonProjectWarehouse
    ) -> None:
        with (
            caplog.at_level(logging.WARNING, logger=_PROJECT_LOGGER),
            pytest.raises(UnknownProjectError),
        ):
            project_warehouse.delete("acme")
        _assert_warning_logged(caplog)

    def test_get_unknown_project_logs_warning(
        self, caplog: pytest.LogCaptureFixture, project_warehouse: JsonProjectWarehouse
    ) -> None:
        with (
            caplog.at_level(logging.WARNING, logger=_PROJECT_LOGGER),
            pytest.raises(UnknownProjectError),
        ):
            project_warehouse.get("ghost")
        _assert_warning_logged(caplog)

    def test_delete_with_networks_logs_warning(
        self,
        caplog: pytest.LogCaptureFixture,
        project_warehouse: JsonProjectWarehouse,
        network_warehouse: JsonNetworkWarehouse,
    ) -> None:
        project_warehouse.create(_project())
        project_warehouse.add_network(_network(), title="v1")
        with (
            caplog.at_level(logging.WARNING, logger=_PROJECT_LOGGER),
            pytest.raises(ProjectHasNetworksError),
        ):
            project_warehouse.delete("acme")
        _assert_warning_logged(caplog)

    def test_add_network_unknown_project_logs_warning(
        self, caplog: pytest.LogCaptureFixture, project_warehouse: JsonProjectWarehouse
    ) -> None:
        with (
            caplog.at_level(logging.WARNING, logger=_PROJECT_LOGGER),
            pytest.raises(UnknownProjectError),
        ):
            project_warehouse.add_network(_network(project="ghost"), title="v1")
        _assert_warning_logged(caplog)

    def test_list_networks_unknown_project_logs_warning(
        self, caplog: pytest.LogCaptureFixture, project_warehouse: JsonProjectWarehouse
    ) -> None:
        with (
            caplog.at_level(logging.WARNING, logger=_PROJECT_LOGGER),
            pytest.raises(UnknownProjectError),
        ):
            project_warehouse.list_networks("ghost")
        _assert_warning_logged(caplog)


class TestJobStoreLogging:
    def test_creating_a_job_logs_at_info(
        self, caplog: pytest.LogCaptureFixture, job_store: JobStore
    ) -> None:
        with caplog.at_level(logging.INFO, logger=_JOB_STORE_LOGGER):
            job_id = job_store.create().job_id
        assert any(job_id in record.getMessage() for record in caplog.records)

    def test_reading_a_job_logs_at_debug(
        self, caplog: pytest.LogCaptureFixture, job_store: JobStore
    ) -> None:
        job_id = job_store.create().job_id
        with caplog.at_level(logging.DEBUG, logger=_JOB_STORE_LOGGER):
            job_store.get(job_id)
        assert any(
            record.levelno == logging.DEBUG and "read job" in record.message
            for record in caplog.records
        )

    def test_an_unknown_job_logs_a_warning_with_its_error(
        self, caplog: pytest.LogCaptureFixture, job_store: JobStore
    ) -> None:
        with (
            caplog.at_level(logging.WARNING, logger=_JOB_STORE_LOGGER),
            pytest.raises(UnknownJobError),
        ):
            job_store.mark_running(JobId("nope"))
        assert [record.levelno for record in caplog.records] == [logging.WARNING]

    def test_a_refused_conflicting_outcome_stays_at_error(
        self, caplog: pytest.LogCaptureFixture, job_store: JobStore
    ) -> None:
        """A refusal that does not raise cannot go through log_and_raise, and it is a
        genuine fault rather than an expected miss, so it keeps its own ERROR record."""
        job_id = job_store.create().job_id
        job_store.record_outcome(job_id, Outcome.success(ResultRef(key="k")))
        with caplog.at_level(logging.ERROR, logger=_JOB_STORE_LOGGER):
            job_store.record_outcome(job_id, Outcome.failure(FailureReason.INFEASIBLE, "no"))
        assert [record.levelno for record in caplog.records] == [logging.ERROR]


class TestPackageLogger:
    def test_has_a_null_handler_by_default(self) -> None:
        handlers = logging.getLogger("tz_ps_datawarehouse").handlers
        assert any(isinstance(handler, logging.NullHandler) for handler in handlers)


class TestExceptionChaining:
    """log_and_raise moves the raise out of the caller's except block, where ruff's
    B904 cannot see it, so these stand in for the rule."""

    def test_a_cause_is_recorded_as_the_direct_cause(self) -> None:
        cause = ValueError("underlying")

        with pytest.raises(RuntimeError) as raised:
            log_and_raise(logging.getLogger(__name__), RuntimeError("wrapper"), cause)

        assert raised.value.__cause__ is cause

    def test_omitting_a_cause_leaves_the_implicit_context_intact(self) -> None:
        with pytest.raises(RuntimeError) as raised:
            try:
                raise ValueError("underlying")
            except ValueError:
                log_and_raise(logging.getLogger(__name__), RuntimeError("wrapper"))

        assert raised.value.__suppress_context__ is False
        assert isinstance(raised.value.__context__, ValueError)


@pytest.mark.parametrize(
    ("url", "cause"),
    [("not a url", ArgumentError), ("sqlite+bogusdriver:///x.db", NoSuchModuleError)],
)
def test_a_url_sqlalchemy_rejects_names_its_rejection_as_the_cause(
    url: str, cause: type[Exception]
) -> None:
    with pytest.raises(UnusableSqliteUrlError) as raised:
        SqliteJobStore(url)

    assert isinstance(raised.value.__cause__, cause)
