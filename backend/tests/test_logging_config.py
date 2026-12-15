"""Tests for tz_ps_conductor.logging_config: the pydantic config models and
configure_logging()'s handler setup.
"""

from __future__ import annotations

import importlib.metadata
import logging
import logging.handlers
import re
from collections.abc import Generator, Iterator
from contextlib import contextmanager
from pathlib import Path
from typing import override

import pypsa
import pytest
from pydantic import ValidationError
from tz_ps_models import NetworkFileWarning
from tz_ps_ports import LIBRARY_LOGGER_ENTRY_POINT_GROUP, set_log_context

from tz_ps_conductor.logging_config import (
    FileLoggingConfig,
    LoggingConfig,
    clear_logging_handlers,
    configure_forwarded_logging,
    configure_log_export,
    configure_logging,
)

_LOGGER_NAME = "tz_ps_datawarehouse"


class TestLevelValidation:
    def test_accepts_a_lowercase_level(self) -> None:
        assert LoggingConfig(console_level="info").console_level == "INFO"

    def test_rejects_an_unknown_level(self) -> None:
        with pytest.raises(ValidationError):
            LoggingConfig(console_level="LOUD")

    def test_file_level_defaults_to_info(self) -> None:
        assert FileLoggingConfig(path="warehouse.log").level == "INFO"

    def test_a_file_may_name_only_its_level(self) -> None:
        config = LoggingConfig.model_validate({"file": {"level": "debug"}})

        assert config.file == FileLoggingConfig(level="DEBUG")
        assert config.file.path is None

    def test_rejects_an_unknown_file_level(self) -> None:
        with pytest.raises(ValidationError):
            FileLoggingConfig(path="warehouse.log", level="LOUD")

    def test_rejects_an_unknown_extra_key(self) -> None:
        with pytest.raises(ValidationError):
            LoggingConfig.model_validate({"console_level": "INFO", "extra": "nope"})


class TestConfigureLogging:
    def test_defaults_to_warning_console_only(self) -> None:
        configure_logging(LoggingConfig())
        handlers = logging.getLogger(_LOGGER_NAME).handlers
        assert len(handlers) == 1
        assert isinstance(handlers[0], logging.StreamHandler)
        assert handlers[0].level == logging.WARNING

    def test_sets_the_console_handler_level(self) -> None:
        configure_logging(LoggingConfig(console_level="DEBUG"))
        handler = logging.getLogger(_LOGGER_NAME).handlers[0]
        assert handler.level == logging.DEBUG

    def test_attaches_a_timed_rotating_file_handler_when_configured(self, tmp_path: Path) -> None:
        log_path = tmp_path / "logs" / "warehouse.log"
        configure_logging(LoggingConfig(file=FileLoggingConfig(path=str(log_path))))
        handlers = logging.getLogger(_LOGGER_NAME).handlers
        file_handlers = [
            h for h in handlers if isinstance(h, logging.handlers.TimedRotatingFileHandler)
        ]
        assert len(file_handlers) == 1
        assert file_handlers[0].level == logging.INFO
        assert log_path.parent.is_dir()

    def test_a_file_with_no_path_attaches_no_file_handler(self) -> None:
        configure_logging(LoggingConfig(file=FileLoggingConfig(level="DEBUG")))

        handlers = logging.getLogger(_LOGGER_NAME).handlers
        assert [type(handler) for handler in handlers] == [logging.StreamHandler]
        assert logging.getLogger(_LOGGER_NAME).level == logging.WARNING

    def test_creates_missing_parent_directories(self, tmp_path: Path) -> None:
        log_path = tmp_path / "a" / "b" / "c" / "warehouse.log"
        configure_logging(LoggingConfig(file=FileLoggingConfig(path=str(log_path))))
        assert log_path.parent.is_dir()

    def test_is_a_no_op_when_the_config_is_unchanged(self) -> None:
        configure_logging(LoggingConfig(console_level="INFO"))
        handler_before = logging.getLogger(_LOGGER_NAME).handlers[0]
        configure_logging(LoggingConfig(console_level="INFO"))
        handler_after = logging.getLogger(_LOGGER_NAME).handlers[0]
        assert handler_before is handler_after

    def test_replaces_handlers_when_the_config_changes(self) -> None:
        configure_logging(LoggingConfig(console_level="INFO"))
        handler_before = logging.getLogger(_LOGGER_NAME).handlers[0]
        configure_logging(LoggingConfig(console_level="DEBUG"))
        handlers_after = logging.getLogger(_LOGGER_NAME).handlers
        assert len(handlers_after) == 1
        assert handlers_after[0] is not handler_before
        assert handlers_after[0].level == logging.DEBUG

    def test_console_at_warning_with_no_file_leaves_debug_disabled(self) -> None:
        configure_logging(LoggingConfig())
        logger = logging.getLogger(_LOGGER_NAME)
        assert not logger.isEnabledFor(logging.DEBUG)
        assert logger.isEnabledFor(logging.WARNING)

    def test_a_file_at_info_enables_info_but_not_debug(self, tmp_path: Path) -> None:
        log_path = tmp_path / "warehouse.log"
        configure_logging(LoggingConfig(file=FileLoggingConfig(path=str(log_path))))
        logger = logging.getLogger(_LOGGER_NAME)
        assert not logger.isEnabledFor(logging.DEBUG)
        assert logger.isEnabledFor(logging.INFO)

    def test_an_error_console_still_makes_warning_records(self) -> None:
        configure_logging(LoggingConfig(console_level="ERROR"))
        logger = logging.getLogger(_LOGGER_NAME)
        assert logger.isEnabledFor(logging.WARNING)
        assert logger.handlers[0].level == logging.ERROR

    def test_a_debug_console_enables_debug(self) -> None:
        configure_logging(LoggingConfig(console_level="DEBUG"))
        assert logging.getLogger(_LOGGER_NAME).isEnabledFor(logging.DEBUG)

    def test_keeps_fourteen_days_of_log_files(self, tmp_path: Path) -> None:
        log_path = tmp_path / "warehouse.log"
        configure_logging(LoggingConfig(file=FileLoggingConfig(path=str(log_path))))
        file_handler = next(
            h
            for h in logging.getLogger(_LOGGER_NAME).handlers
            if isinstance(h, logging.handlers.TimedRotatingFileHandler)
        )
        assert file_handler.backupCount == 14

    def test_disables_propagation(self) -> None:
        configure_logging(LoggingConfig())
        assert logging.getLogger(_LOGGER_NAME).propagate is False

    def test_closes_file_handler_when_reconfiguring_away_from_file_logging(
        self, tmp_path: Path
    ) -> None:
        log_path = tmp_path / "warehouse.log"
        configure_logging(LoggingConfig(file=FileLoggingConfig(path=str(log_path))))
        file_handlers = [
            h
            for h in logging.getLogger(_LOGGER_NAME).handlers
            if isinstance(h, logging.handlers.TimedRotatingFileHandler)
        ]
        old_file_handler = file_handlers[0]
        assert old_file_handler.stream is not None
        assert not old_file_handler.stream.closed

        # Reconfigure away from file logging
        configure_logging(LoggingConfig(console_level="INFO"))

        # Old file handler's stream should be closed or None
        if old_file_handler.stream is not None:
            assert old_file_handler.stream.closed
        # else: stream was set to None by handler.close()

    def test_closes_handlers_during_reset_for_tests(self, tmp_path: Path) -> None:
        log_path = tmp_path / "warehouse.log"
        configure_logging(LoggingConfig(file=FileLoggingConfig(path=str(log_path))))
        file_handlers = [
            h
            for h in logging.getLogger(_LOGGER_NAME).handlers
            if isinstance(h, logging.handlers.TimedRotatingFileHandler)
        ]
        old_file_handler = file_handlers[0]
        stream_before = old_file_handler.stream
        assert stream_before is not None
        assert not stream_before.closed

        # Reset for tests
        clear_logging_handlers()

        # Old file handler's stream should be closed or None
        stream_after = old_file_handler.stream
        if stream_after is not None:
            assert stream_after.closed
        # else: stream was set to None by handler.close()


_OUR_TIMESTAMP = r"\d{4}-\d\d-\d\d \d\d:\d\d:\d\d,\d{3}"


class _DeclaredLibraryLogger:
    name = "tz_test_declared_library"
    value = "tz_test_declared_library"


@pytest.fixture
def declared_library() -> Generator[str]:
    """A library logger only an installed distribution's entry point names."""
    real = importlib.metadata.entry_points

    def with_the_declared_logger(*, group: str) -> object:
        if group == LIBRARY_LOGGER_ENTRY_POINT_GROUP:
            return [*real(group=group), _DeclaredLibraryLogger()]
        return real(group=group)

    with pytest.MonkeyPatch.context() as patch:
        patch.setattr(importlib.metadata, "entry_points", with_the_declared_logger)
        yield _DeclaredLibraryLogger.value
        # While still patched, so the reset reaches the declared logger.
        clear_logging_handlers()


def _configure_a_file_at_info(tmp_path: Path) -> Path:
    log_path = tmp_path / "conductor.log"
    configure_logging(LoggingConfig(file=FileLoggingConfig(path=str(log_path))))
    return log_path


class TestThirdPartyRouting:
    @pytest.mark.parametrize(
        "name",
        [
            "uvicorn.error",
            "uvicorn.access",
            "dbos",
            "alembic.runtime.migration",
            "sqlalchemy.engine",
            "httpx",
            "pypsa",
            "linopy",
            "calliope",
        ],
    )
    def test_a_warning_reaches_the_file_in_our_format(self, tmp_path: Path, name: str) -> None:
        # Arrange
        log_path = _configure_a_file_at_info(tmp_path)

        # Act
        logging.getLogger(name).warning("a third-party warning")

        # Assert
        line = f"{_OUR_TIMESTAMP} WARNING {re.escape(name)} a third-party warning"
        assert re.fullmatch(line, log_path.read_text(encoding="utf-8").strip())

    @pytest.mark.parametrize("name", ["pypsa", "linopy", "calliope", "pypsa.optimization"])
    def test_an_info_from_a_solve_library_does_not_reach_the_file(
        self, tmp_path: Path, name: str
    ) -> None:
        # Arrange
        log_path = _configure_a_file_at_info(tmp_path)

        # Act
        logging.getLogger(name).info("a solve library's detail")

        # Assert
        assert log_path.read_text(encoding="utf-8") == ""

    def test_a_declared_library_reaches_the_file_at_warning_only(
        self, tmp_path: Path, declared_library: str
    ) -> None:
        # Arrange
        log_path = _configure_a_file_at_info(tmp_path)

        # Act
        logging.getLogger(declared_library).info("a declared library's detail")
        logging.getLogger(declared_library).warning("a declared library's warning")

        # Assert
        line = f"{_OUR_TIMESTAMP} WARNING {declared_library} a declared library's warning"
        assert re.fullmatch(line, log_path.read_text(encoding="utf-8").strip())

    def test_an_info_from_uvicorn_reaches_the_file(self, tmp_path: Path) -> None:
        # Arrange
        log_path = _configure_a_file_at_info(tmp_path)

        # Act
        logging.getLogger("uvicorn.error").info("Application startup complete.")

        # Assert
        assert "INFO uvicorn.error Application startup complete." in log_path.read_text(
            encoding="utf-8"
        )


class TestLogContext:
    def test_a_record_made_in_a_context_names_the_ids_it_holds(self, tmp_path: Path) -> None:
        # Arrange
        log_path = _configure_a_file_at_info(tmp_path)

        # Act
        with set_log_context(run="run-1", job="job-1"):
            logging.getLogger(_LOGGER_NAME).warning("in an attempt")

        # Assert
        line = f"{_OUR_TIMESTAMP} WARNING {_LOGGER_NAME} \\[run=run-1 job=job-1\\] in an attempt"
        assert re.fullmatch(line, log_path.read_text(encoding="utf-8").strip())

    def test_a_record_made_in_a_step_of_a_workflow_run_names_the_run_and_the_step_before_a_solve(
        self, tmp_path: Path
    ) -> None:
        # Arrange
        log_path = _configure_a_file_at_info(tmp_path)

        # Act
        with (
            set_log_context(workflow_run="workflow-run-1", step="years/2/solve"),
            set_log_context(run="run-1", job="job-1"),
        ):
            logging.getLogger(_LOGGER_NAME).warning("in a solve of a step")

        # Assert
        context = "workflow_run=workflow-run-1 step=years/2/solve run=run-1 job=job-1"
        line = f"{_OUR_TIMESTAMP} WARNING {_LOGGER_NAME} \\[{context}\\] in a solve of a step"
        assert re.fullmatch(line, log_path.read_text(encoding="utf-8").strip())

    def test_a_record_made_after_a_context_names_no_id(self, tmp_path: Path) -> None:
        # Arrange
        log_path = _configure_a_file_at_info(tmp_path)
        with set_log_context(request="request-1", run="run-1", job="job-1"):
            pass

        # Act
        logging.getLogger(_LOGGER_NAME).warning("outside every context")

        # Assert
        line = f"{_OUR_TIMESTAMP} WARNING {_LOGGER_NAME} outside every context"
        assert re.fullmatch(line, log_path.read_text(encoding="utf-8").strip())

    def test_a_file_reader_s_warning_names_the_place_its_message_leaves_out(
        self, tmp_path: Path
    ) -> None:
        # Arrange
        log_path = _configure_a_file_at_info(tmp_path)

        # Act
        with set_log_context(job="job-1"):
            logging.getLogger(_LOGGER_NAME).warning(
                "The value is not valid",
                extra=NetworkFileWarning.build_log_extra("Generator", "gas 1", "p_nom"),
            )

        # Assert
        line = (
            f"{_OUR_TIMESTAMP} WARNING {_LOGGER_NAME} \\[job=job-1\\] "
            "Generator.gas 1.p_nom: The value is not valid"
        )
        assert re.fullmatch(line, log_path.read_text(encoding="utf-8").strip())


class TestForwardedLogging:
    def test_a_package_logger_keeps_no_handler_and_hands_its_records_on(
        self, tmp_path: Path
    ) -> None:
        # Arrange: handlers from an earlier configure, which a solve process must drop.
        file = FileLoggingConfig(path=str(tmp_path / "conductor.log"), level="DEBUG")
        configure_logging(LoggingConfig(file=file))

        forwarded: list[logging.LogRecord] = []

        # Act
        configure_forwarded_logging(LoggingConfig(file=file), forwarded.append)
        logging.getLogger(_LOGGER_NAME).debug("handed on")

        # Assert
        logger = logging.getLogger(_LOGGER_NAME)
        assert (logger.handlers, logger.propagate, logger.level) == ([], True, logging.DEBUG)
        assert [record.getMessage() for record in forwarded] == ["handed on"]

    def test_a_declared_library_is_handed_on_at_warning_only(self, declared_library: str) -> None:
        # Arrange: a solver lowers its library's logger for the span of a solve.
        forwarded: list[logging.LogRecord] = []
        configure_forwarded_logging(LoggingConfig(console_level="DEBUG"), forwarded.append)
        logging.getLogger(declared_library).setLevel(logging.DEBUG)
        logger = logging.getLogger(f"{declared_library}.optimization")

        # Act
        logger.info("a declared library's detail")
        logger.warning("a declared library's warning")

        # Assert
        assert [record.getMessage() for record in forwarded] == ["a declared library's warning"]


_UNROUTED_LOGGER_NAME = "tz_test_unrouted"


class _CollectingHandler(logging.Handler):
    def __init__(self, messages: list[str]) -> None:
        super().__init__()
        self._messages = messages

    @override
    def emit(self, record: logging.LogRecord) -> None:
        self._messages.append(record.getMessage())


@contextmanager
def _start_from_a_bare_root() -> Iterator[logging.Logger]:
    """The root as a process starts it. pytest's handlers alone make ``logging.basicConfig``
    do nothing, and pytest adds them for each phase, so a fixture cannot take them off."""
    root = logging.getLogger()
    handlers, level = root.handlers, root.level
    root.handlers = []
    root.setLevel(logging.WARNING)
    try:
        yield root
    finally:
        root.handlers = handlers
        root.setLevel(level)


class TestRootLogger:
    def test_a_network_built_after_configuring_leaves_only_our_handlers_on_the_root(
        self, tmp_path: Path
    ) -> None:
        with _start_from_a_bare_root() as root:
            # Arrange
            _configure_a_file_at_info(tmp_path)

            # Act
            pypsa.Network()

            # Assert
            assert root.handlers == logging.getLogger(_LOGGER_NAME).handlers

    def test_an_unrouted_info_after_a_network_is_built_does_not_reach_stderr(
        self, tmp_path: Path, capsys: pytest.CaptureFixture[str]
    ) -> None:
        with _start_from_a_bare_root():
            # Arrange
            _configure_a_file_at_info(tmp_path)
            pypsa.Network()

            # Act
            logging.getLogger(_UNROUTED_LOGGER_NAME).info("an unrouted detail")

        # Assert
        assert "an unrouted detail" not in capsys.readouterr().err

    def test_an_unrouted_warning_reaches_the_file_in_our_format(self, tmp_path: Path) -> None:
        with _start_from_a_bare_root():
            # Arrange
            log_path = _configure_a_file_at_info(tmp_path)

            # Act
            logging.getLogger(_UNROUTED_LOGGER_NAME).warning("an unrouted warning")

        # Assert
        line = f"{_OUR_TIMESTAMP} WARNING {_UNROUTED_LOGGER_NAME} an unrouted warning"
        assert re.fullmatch(line, log_path.read_text(encoding="utf-8").strip())

    def test_an_unrouted_info_does_not_reach_the_file_whatever_the_roots_level(
        self, tmp_path: Path
    ) -> None:
        with _start_from_a_bare_root() as root:
            # Arrange
            root.setLevel(logging.DEBUG)
            log_path = _configure_a_file_at_info(tmp_path)

            # Act
            logging.getLogger(_UNROUTED_LOGGER_NAME).info("an unrouted detail")

        # Assert
        assert log_path.read_text(encoding="utf-8") == ""

    def test_an_export_added_after_configuring_takes_an_unrouted_warning_until_it_is_removed(
        self, tmp_path: Path
    ) -> None:
        exported: list[str] = []
        export = _CollectingHandler(exported)
        with _start_from_a_bare_root():
            # Arrange
            _configure_a_file_at_info(tmp_path)

            # Act
            configure_log_export(export)
            logging.getLogger(_UNROUTED_LOGGER_NAME).warning("exported")
            configure_log_export(None)
            logging.getLogger(_UNROUTED_LOGGER_NAME).warning("not exported")

        # Assert
        assert exported == ["exported"]

    def test_a_solve_process_keeps_only_its_forwarding_handler_on_the_root(
        self, tmp_path: Path
    ) -> None:
        with _start_from_a_bare_root() as root:
            # Arrange
            _configure_a_file_at_info(tmp_path)

            # Act
            configure_forwarded_logging(LoggingConfig(), lambda record: None)
            pypsa.Network()

            # Assert
            assert [type(handler).__name__ for handler in root.handlers] == ["_ForwardingHandler"]
