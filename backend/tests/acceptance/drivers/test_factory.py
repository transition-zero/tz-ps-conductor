import os
import subprocess
import sys
from pathlib import Path

import pytest
from tz_ps_testing.paths import BACKEND

from tests.acceptance.drivers.factory import (
    PROTOCOL_VARIABLE,
    AcceptanceProtocol,
    build_drivers,
    read_protocol,
)
from tests.acceptance.drivers.http.network import HttpNetworkDriver
from tests.acceptance.drivers.http.project import HttpProjectDriver
from tests.acceptance.drivers.http.run import HttpRunDriver
from tests.acceptance.drivers.python_api.network import PythonNetworkDriver
from tests.acceptance.drivers.python_api.project import PythonProjectDriver
from tests.acceptance.support.server import ConductorServer


def test_no_protocol_named_is_http() -> None:
    assert read_protocol({}) is AcceptanceProtocol.HTTP


def test_python_names_the_python_protocol() -> None:
    assert read_protocol({PROTOCOL_VARIABLE: "python"}) is AcceptanceProtocol.PYTHON


def test_an_unknown_protocol_is_refused_naming_http_and_python() -> None:
    with pytest.raises(pytest.UsageError) as refused:
        read_protocol({PROTOCOL_VARIABLE: "cli"})

    assert "'cli'" in str(refused.value)
    assert "http" in str(refused.value)
    assert "python" in str(refused.value)


def test_the_http_protocol_builds_drivers_on_the_server_it_starts(tmp_path: Path) -> None:
    # Arrange
    started: list[str] = []
    solver_harness = tmp_path / "server" / "solver_harness"

    def start_server() -> ConductorServer:
        started.append("http://127.0.0.1:1234/")
        return ConductorServer(started[-1], 1, {}, solver_harness)

    # Act
    drivers = build_drivers(AcceptanceProtocol.HTTP, start_server, tmp_path / "files")

    # Assert
    assert started == ["http://127.0.0.1:1234/"]
    assert isinstance(drivers.network, HttpNetworkDriver)
    assert drivers.network.base_url == "http://127.0.0.1:1234/"
    assert isinstance(drivers.project, HttpProjectDriver)
    assert drivers.project.base_url == "http://127.0.0.1:1234/"
    assert isinstance(drivers.run, HttpRunDriver)
    assert drivers.run._solver_harness == solver_harness


def test_the_python_protocol_builds_drivers_and_starts_no_server(tmp_path: Path) -> None:
    # Arrange
    def start_server() -> ConductorServer:
        raise AssertionError("the python protocol started a server")

    # Act
    drivers = build_drivers(AcceptanceProtocol.PYTHON, start_server, tmp_path)

    # Assert
    assert isinstance(drivers.network, PythonNetworkDriver)
    assert isinstance(drivers.project, PythonProjectDriver)


def test_an_unknown_protocol_stops_the_suite_before_any_test_runs() -> None:
    # Arrange
    environment = {**os.environ, PROTOCOL_VARIABLE: "cli"}

    # Act
    result = subprocess.run(
        [sys.executable, "-m", "pytest", "tests/acceptance/support/test_alias.py"]
        + ["-p", "no:cacheprovider"],
        cwd=BACKEND,
        env=environment,
        capture_output=True,
        text=True,
        check=False,
    )

    # Assert
    output = result.stdout + result.stderr
    assert result.returncode == pytest.ExitCode.USAGE_ERROR, output
    assert "http" in output
    assert "python" in output
    assert "passed" not in output
