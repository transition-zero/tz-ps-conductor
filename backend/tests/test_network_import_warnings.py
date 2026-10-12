from __future__ import annotations

import logging
import threading
from pathlib import Path
from types import SimpleNamespace
from typing import Any

from tz_ps_models import (
    ImportFailureReason,
    ImportRequest,
    NetworkFileWarning,
)

from tz_ps_composer.network_imports import NetworkImports

_logger = logging.getLogger("tz_ps_pypsa.fake_reader")


def _log_located_warning(message: str) -> None:
    _logger.warning(message, extra=NetworkFileWarning.build_log_extra("Carrier", attribute="co2"))


class _Project:
    def __init__(self, read_file: Any) -> None:
        self._read_file = read_file

    def import_network(self, *_: Any, **__: Any) -> Any:
        self._read_file()
        return SimpleNamespace(version_id="v1")


def _build_imports(read_file: Any) -> NetworkImports:
    request = ImportRequest(
        project="acme", name="iberia", framework="pypsa", file_name="f.nc", staged_file="s"
    )
    store = SimpleNamespace(get=lambda _: SimpleNamespace(request=request))
    staging = SimpleNamespace(build_path=lambda _: Path("s"))
    projects = SimpleNamespace(get=lambda _: _Project(read_file))
    return NetworkImports(
        projects=projects,  # type: ignore[arg-type]
        store=store,
        staging=staging,  # type: ignore[arg-type]
        executor=SimpleNamespace(),
    )


def test_a_failed_import_keeps_the_warnings_logged_before_it_failed() -> None:
    # Arrange
    def read_then_fail() -> None:
        _log_located_warning("dropped co2")
        raise ValueError("bad values")

    imports = _build_imports(read_then_fail)

    # Act
    outcome = imports.import_staged_file("import-1")

    # Assert
    assert outcome.failure_reason is ImportFailureReason.NETWORK_FILE_UNREADABLE
    assert [(w.location, w.message) for w in outcome.warnings] == [("Carrier..co2", "dropped co2")]


def test_a_warning_logged_on_another_thread_is_not_captured() -> None:
    # Arrange
    def read_while_another_thread_warns() -> None:
        other = threading.Thread(target=_log_located_warning, args=("not ours",))
        other.start()
        other.join()
        _log_located_warning("ours")

    imports = _build_imports(read_while_another_thread_warns)

    # Act
    outcome = imports.import_staged_file("import-1")

    # Assert
    assert [w.message for w in outcome.warnings] == ["ours"]
