"""Adapter logging: activity at INFO/DEBUG, and a DEBUG record paired with every
domain error raised.
"""

from __future__ import annotations

import logging
from pathlib import Path

import pytest
from sqlalchemy.exc import ArgumentError, NoSuchModuleError
from tz_ps_datawarehouse import (
    LastVersionError,
    NetworkAlreadyExistsError,
    NetworkNotFoundError,
    ProjectAlreadyExistsError,
    ProjectHasNetworksError,
    ProjectNotFoundError,
    RunStore,
    UnknownJobError,
    VersionNotFoundError,
)
from tz_ps_datawarehouse._logging import raise_logged
from tz_ps_datawarehouse.adapters.outbound.git_document_store.json_network_warehouse import (
    JsonNetworkWarehouse,
)
from tz_ps_datawarehouse.adapters.outbound.git_document_store.json_project_warehouse import (
    JsonProjectWarehouse,
)
from tz_ps_datawarehouse.adapters.outbound.sqlite._engine import UnusableSqliteUrlError
from tz_ps_datawarehouse.adapters.outbound.sqlite.run_store import SqliteRunStore
from tz_ps_models import (
    FailureReason,
    NetworkKey,
    NetworkModel,
    Outcome,
    ProjectModel,
    VersionId,
)

RUN = "run-1"

_NETWORK_LOGGER = "tz_ps_datawarehouse.adapters.outbound.git_document_store.json_network_warehouse"
_PROJECT_LOGGER = "tz_ps_datawarehouse.adapters.outbound.git_document_store.json_project_warehouse"
# The parent of every run store adapter's logger, since the suite runs each backend.
_RUN_STORE_LOGGER = "tz_ps_datawarehouse.adapters.outbound"


KEY = NetworkKey(project="acme", name="baseline")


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


def _assert_debug_logged(caplog: pytest.LogCaptureFixture) -> None:
    assert caplog.records
    assert max(record.levelno for record in caplog.records) == logging.DEBUG


class TestNetworkActivityLogging:
    def test_insert_logs_info(
        self, caplog: pytest.LogCaptureFixture, network_warehouse: JsonNetworkWarehouse
    ) -> None:
        with caplog.at_level(logging.INFO, logger=_NETWORK_LOGGER):
            network_warehouse._create_the_first_version(_network(), title="v1")
        assert any(
            record.levelno == logging.INFO and "created network" in record.message
            for record in caplog.records
        )

    def test_update_logs_info(
        self, caplog: pytest.LogCaptureFixture, network_warehouse: JsonNetworkWarehouse
    ) -> None:
        network_warehouse._create_the_first_version(_network(), title="v1")
        with caplog.at_level(logging.INFO, logger=_NETWORK_LOGGER):
            network_warehouse.update(KEY, _network(), "v2")
        assert any(
            record.levelno == logging.INFO and "updated network" in record.message
            for record in caplog.records
        )

    def test_delete_logs_info(
        self, caplog: pytest.LogCaptureFixture, network_warehouse: JsonNetworkWarehouse
    ) -> None:
        network_warehouse._create_the_first_version(_network(), title="v1")
        with caplog.at_level(logging.INFO, logger=_NETWORK_LOGGER):
            network_warehouse.delete(_network().network_key)
        assert any(
            record.levelno == logging.INFO and "deleted network" in record.message
            for record in caplog.records
        )

    def test_get_logs_debug(
        self, caplog: pytest.LogCaptureFixture, network_warehouse: JsonNetworkWarehouse
    ) -> None:
        network_warehouse._create_the_first_version(_network(), title="v1")
        with caplog.at_level(logging.DEBUG, logger=_NETWORK_LOGGER):
            network_warehouse.get_version(_network().network_key)
        assert any(
            record.levelno == logging.DEBUG and "read network" in record.message
            for record in caplog.records
        )

    def test_diff_logs_debug(
        self, caplog: pytest.LogCaptureFixture, network_warehouse: JsonNetworkWarehouse
    ) -> None:
        network_warehouse._create_the_first_version(_network(), title="v1")
        with caplog.at_level(logging.DEBUG, logger=_NETWORK_LOGGER):
            network_warehouse.build_diff(_network())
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

    def test_list_versions_logs_debug(
        self, caplog: pytest.LogCaptureFixture, network_warehouse: JsonNetworkWarehouse
    ) -> None:
        network_warehouse._create_the_first_version(_network(), title="v1")
        with caplog.at_level(logging.DEBUG, logger=_NETWORK_LOGGER):
            network_warehouse.list_versions(_network().network_key)
        assert any(
            record.levelno == logging.DEBUG and "version(s) for network" in record.message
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
    def test_insert_twice_logs_debug(
        self, caplog: pytest.LogCaptureFixture, network_warehouse: JsonNetworkWarehouse
    ) -> None:
        network_warehouse._create_the_first_version(_network(), title="v1")
        with (
            caplog.at_level(logging.DEBUG, logger=_NETWORK_LOGGER),
            pytest.raises(NetworkAlreadyExistsError),
        ):
            network_warehouse._create_the_first_version(_network(), title="v1")
        _assert_debug_logged(caplog)

    def test_update_unknown_network_logs_debug(
        self, caplog: pytest.LogCaptureFixture, network_warehouse: JsonNetworkWarehouse
    ) -> None:
        with (
            caplog.at_level(logging.DEBUG, logger=_NETWORK_LOGGER),
            pytest.raises(NetworkNotFoundError),
        ):
            network_warehouse.update(KEY, _network(), "v2")
        _assert_debug_logged(caplog)

    def test_get_unknown_network_logs_debug(
        self, caplog: pytest.LogCaptureFixture, network_warehouse: JsonNetworkWarehouse
    ) -> None:
        with (
            caplog.at_level(logging.DEBUG, logger=_NETWORK_LOGGER),
            pytest.raises(NetworkNotFoundError),
        ):
            network_warehouse.get_version(_network().network_key)
        _assert_debug_logged(caplog)

    def test_get_unknown_version_logs_debug(
        self, caplog: pytest.LogCaptureFixture, network_warehouse: JsonNetworkWarehouse
    ) -> None:
        network_warehouse._create_the_first_version(_network(), title="v1")
        with (
            caplog.at_level(logging.DEBUG, logger=_NETWORK_LOGGER),
            pytest.raises(VersionNotFoundError),
        ):
            network_warehouse.get_version(_network().network_key, version_id=VersionId("nope"))
        _assert_debug_logged(caplog)

    def test_delete_unknown_network_logs_debug(
        self, caplog: pytest.LogCaptureFixture, network_warehouse: JsonNetworkWarehouse
    ) -> None:
        with (
            caplog.at_level(logging.DEBUG, logger=_NETWORK_LOGGER),
            pytest.raises(NetworkNotFoundError),
        ):
            network_warehouse.delete(_network().network_key)
        _assert_debug_logged(caplog)

    def test_delete_version_unknown_network_logs_debug(
        self, caplog: pytest.LogCaptureFixture, network_warehouse: JsonNetworkWarehouse
    ) -> None:
        with (
            caplog.at_level(logging.DEBUG, logger=_NETWORK_LOGGER),
            pytest.raises(NetworkNotFoundError),
        ):
            network_warehouse.delete_version(_network().network_key, VersionId("nope"))
        _assert_debug_logged(caplog)

    def test_delete_version_unknown_version_logs_debug(
        self, caplog: pytest.LogCaptureFixture, network_warehouse: JsonNetworkWarehouse
    ) -> None:
        network_warehouse._create_the_first_version(_network(), title="v1")
        with (
            caplog.at_level(logging.DEBUG, logger=_NETWORK_LOGGER),
            pytest.raises(VersionNotFoundError),
        ):
            network_warehouse.delete_version(_network().network_key, VersionId("nope"))
        _assert_debug_logged(caplog)

    def test_delete_version_last_version_logs_debug(
        self, caplog: pytest.LogCaptureFixture, network_warehouse: JsonNetworkWarehouse
    ) -> None:
        info = network_warehouse._create_the_first_version(_network(), title="v1")
        with (
            caplog.at_level(logging.DEBUG, logger=_NETWORK_LOGGER),
            pytest.raises(LastVersionError),
        ):
            network_warehouse.delete_version(_network().network_key, info.version_id)
        _assert_debug_logged(caplog)

    def test_list_versions_unknown_network_logs_debug(
        self, caplog: pytest.LogCaptureFixture, network_warehouse: JsonNetworkWarehouse
    ) -> None:
        with (
            caplog.at_level(logging.DEBUG, logger=_NETWORK_LOGGER),
            pytest.raises(NetworkNotFoundError),
        ):
            network_warehouse.list_versions(_network().network_key)
        _assert_debug_logged(caplog)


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

    def test_list_network_records_logs_debug(
        self, caplog: pytest.LogCaptureFixture, project_warehouse: JsonProjectWarehouse
    ) -> None:
        # JsonProjectWarehouse logs nothing itself here: the network warehouse's record read
        # does, so this asserts on the delegated network logger rather than
        # _PROJECT_LOGGER.
        project_warehouse.create(_project())
        with caplog.at_level(logging.DEBUG, logger=_NETWORK_LOGGER):
            project_warehouse.list_network_records("acme")
        assert any(
            record.levelno == logging.DEBUG and "listed network records" in record.message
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
    def test_create_twice_logs_debug(
        self, caplog: pytest.LogCaptureFixture, project_warehouse: JsonProjectWarehouse
    ) -> None:
        project_warehouse.create(_project())
        with (
            caplog.at_level(logging.DEBUG, logger=_PROJECT_LOGGER),
            pytest.raises(ProjectAlreadyExistsError),
        ):
            project_warehouse.create(_project())
        _assert_debug_logged(caplog)

    def test_update_unknown_project_logs_debug(
        self, caplog: pytest.LogCaptureFixture, project_warehouse: JsonProjectWarehouse
    ) -> None:
        with (
            caplog.at_level(logging.DEBUG, logger=_PROJECT_LOGGER),
            pytest.raises(ProjectNotFoundError),
        ):
            project_warehouse.update(_project())
        _assert_debug_logged(caplog)

    def test_delete_unknown_project_logs_debug(
        self, caplog: pytest.LogCaptureFixture, project_warehouse: JsonProjectWarehouse
    ) -> None:
        with (
            caplog.at_level(logging.DEBUG, logger=_PROJECT_LOGGER),
            pytest.raises(ProjectNotFoundError),
        ):
            project_warehouse.delete("acme")
        _assert_debug_logged(caplog)

    def test_get_unknown_project_logs_debug(
        self, caplog: pytest.LogCaptureFixture, project_warehouse: JsonProjectWarehouse
    ) -> None:
        with (
            caplog.at_level(logging.DEBUG, logger=_PROJECT_LOGGER),
            pytest.raises(ProjectNotFoundError),
        ):
            project_warehouse.get("ghost")
        _assert_debug_logged(caplog)

    def test_delete_with_networks_logs_debug(
        self,
        caplog: pytest.LogCaptureFixture,
        project_warehouse: JsonProjectWarehouse,
        network_warehouse: JsonNetworkWarehouse,
    ) -> None:
        project_warehouse.create(_project())
        network_warehouse.add(_network(), "v1")
        with (
            caplog.at_level(logging.DEBUG, logger=_PROJECT_LOGGER),
            pytest.raises(ProjectHasNetworksError),
        ):
            project_warehouse.delete("acme")
        _assert_debug_logged(caplog)

    def test_add_unknown_project_logs_debug(
        self, caplog: pytest.LogCaptureFixture, network_warehouse: JsonNetworkWarehouse
    ) -> None:
        with (
            caplog.at_level(logging.DEBUG, logger=_NETWORK_LOGGER),
            pytest.raises(ProjectNotFoundError),
        ):
            network_warehouse.add(_network(project="ghost"), "v1")
        _assert_debug_logged(caplog)

    def test_list_network_records_unknown_project_logs_debug(
        self, caplog: pytest.LogCaptureFixture, project_warehouse: JsonProjectWarehouse
    ) -> None:
        with (
            caplog.at_level(logging.DEBUG, logger=_PROJECT_LOGGER),
            pytest.raises(ProjectNotFoundError),
        ):
            project_warehouse.list_network_records("ghost")
        _assert_debug_logged(caplog)


class TestRunStoreLogging:
    def test_creating_a_job_logs_at_info(
        self, caplog: pytest.LogCaptureFixture, run_store: RunStore
    ) -> None:
        with caplog.at_level(logging.INFO, logger=_RUN_STORE_LOGGER):
            job_id = run_store.create_job(RUN)
        assert any(job_id in record.getMessage() for record in caplog.records)

    def test_reading_a_job_logs_at_debug(
        self, caplog: pytest.LogCaptureFixture, run_store: RunStore
    ) -> None:
        job_id = run_store.create_job(RUN)
        with caplog.at_level(logging.DEBUG, logger=_RUN_STORE_LOGGER):
            run_store.get_job(job_id)
        assert any(
            record.levelno == logging.DEBUG and "read job" in record.message
            for record in caplog.records
        )

    def test_an_unknown_job_logs_at_debug_with_its_error(
        self, caplog: pytest.LogCaptureFixture, run_store: RunStore
    ) -> None:
        with (
            caplog.at_level(logging.DEBUG, logger=_RUN_STORE_LOGGER),
            pytest.raises(UnknownJobError),
        ):
            run_store.mark_running("nope")
        _assert_debug_logged(caplog)

    def test_a_refused_conflicting_outcome_stays_at_error(
        self, caplog: pytest.LogCaptureFixture, run_store: RunStore
    ) -> None:
        """A refusal that does not raise cannot go through raise_logged, and it is a
        genuine fault rather than an expected miss, so it keeps its own ERROR record."""
        job_id = run_store.create_job(RUN)
        run_store.record_outcome(job_id, Outcome.build_success())
        with caplog.at_level(logging.ERROR, logger=_RUN_STORE_LOGGER):
            run_store.record_outcome(job_id, Outcome.build_failure(FailureReason.INFEASIBLE, "no"))
        assert [record.levelno for record in caplog.records] == [logging.ERROR]


class TestPackageLogger:
    def test_has_a_null_handler_by_default(self) -> None:
        handlers = logging.getLogger("tz_ps_datawarehouse").handlers
        assert any(isinstance(handler, logging.NullHandler) for handler in handlers)


class TestRaiseLogged:
    def test_a_raise_makes_one_debug_record_on_the_callers_logger(
        self, caplog: pytest.LogCaptureFixture
    ) -> None:
        caller = logging.getLogger("tests.raise_logged_caller")

        # Act
        with caplog.at_level(logging.DEBUG), pytest.raises(RuntimeError):
            raise_logged(caller, RuntimeError("refused"))

        # Assert
        assert [(record.name, record.levelno) for record in caplog.records] == [
            (caller.name, logging.DEBUG)
        ]


class TestExceptionChaining:
    """raise_logged moves the raise out of the caller's except block, where ruff's
    B904 cannot see it, so these stand in for the rule."""

    def test_a_cause_is_recorded_as_the_direct_cause(self) -> None:
        cause = ValueError("underlying")

        with pytest.raises(RuntimeError) as raised:
            raise_logged(logging.getLogger(__name__), RuntimeError("wrapper"), cause)

        assert raised.value.__cause__ is cause

    def test_omitting_a_cause_leaves_the_implicit_context_intact(self) -> None:
        with pytest.raises(RuntimeError) as raised:
            try:
                raise ValueError("underlying")
            except ValueError:
                raise_logged(logging.getLogger(__name__), RuntimeError("wrapper"))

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
        SqliteRunStore(url)

    assert isinstance(raised.value.__cause__, cause)
