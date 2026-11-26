from __future__ import annotations

from collections.abc import Callable, Mapping
from dataclasses import dataclass
from enum import StrEnum
from pathlib import Path

import pytest

from tests.acceptance.drivers.http.capability import HttpCapabilityDriver
from tests.acceptance.drivers.http.component import HttpComponentDriver
from tests.acceptance.drivers.http.framework import HttpFrameworkDriver
from tests.acceptance.drivers.http.import_ import HttpImportDriver
from tests.acceptance.drivers.http.network import HttpNetworkDriver
from tests.acceptance.drivers.http.network_object import HttpNetworkObjectDriver
from tests.acceptance.drivers.http.project import HttpProjectDriver
from tests.acceptance.drivers.http.run import HttpRunDriver
from tests.acceptance.drivers.http.series import HttpSeriesDriver
from tests.acceptance.drivers.http.workflow import HttpWorkflowDriver
from tests.acceptance.drivers.interfaces import (
    CapabilityDriver,
    ComponentDriver,
    FrameworkDriver,
    ImportDriver,
    NetworkDriver,
    NetworkObjectDriver,
    ProjectDriver,
    RunDriver,
    SeriesDriver,
    WorkflowDriver,
)
from tests.acceptance.drivers.python_api.capability import PythonCapabilityDriver
from tests.acceptance.drivers.python_api.component import PythonComponentDriver
from tests.acceptance.drivers.python_api.framework import PythonFrameworkDriver
from tests.acceptance.drivers.python_api.import_ import PythonImportDriver
from tests.acceptance.drivers.python_api.network import PythonNetworkDriver
from tests.acceptance.drivers.python_api.network_object import PythonNetworkObjectDriver
from tests.acceptance.drivers.python_api.project import PythonProjectDriver
from tests.acceptance.drivers.python_api.run import PythonRunDriver
from tests.acceptance.drivers.python_api.series import PythonSeriesDriver
from tests.acceptance.drivers.python_api.workflow import PythonWorkflowDriver
from tests.acceptance.support.server import ConductorServer

PROTOCOL_VARIABLE = "ACCEPTANCE_PROTOCOL"


class AcceptanceProtocol(StrEnum):
    HTTP = "http"
    PYTHON = "python"


@dataclass(frozen=True)
class Drivers:
    project: ProjectDriver
    network: NetworkDriver
    component: ComponentDriver
    import_: ImportDriver
    run: RunDriver
    network_object: NetworkObjectDriver
    series: SeriesDriver
    workflow: WorkflowDriver
    framework: FrameworkDriver
    capability: CapabilityDriver


def read_protocol(environment: Mapping[str, str]) -> AcceptanceProtocol:
    named = environment.get(PROTOCOL_VARIABLE, AcceptanceProtocol.HTTP.value)
    try:
        return AcceptanceProtocol(named)
    except ValueError:
        choices = " or ".join(protocol.value for protocol in AcceptanceProtocol)
        raise pytest.UsageError(
            f"{PROTOCOL_VARIABLE}={named!r} names no protocol: set it to {choices}."
        ) from None


def find_python_solver_harness(files: Path) -> Path:
    """The folder the library's solver harness reads its instructions from, which the
    library's config must name."""
    return files / "solver_harness"


def build_drivers(
    protocol: AcceptanceProtocol, start_server: Callable[[], ConductorServer], files: Path
) -> Drivers:
    """`start_server` answers a running server, and is called only for http. `files` is
    the folder a driver writes a scenario's files to, outside the system under test."""
    if protocol is AcceptanceProtocol.PYTHON:
        return Drivers(
            PythonProjectDriver(),
            PythonNetworkDriver(),
            PythonComponentDriver(),
            PythonImportDriver(files),
            PythonRunDriver(find_python_solver_harness(files)),
            PythonNetworkObjectDriver(),
            PythonSeriesDriver(),
            PythonWorkflowDriver(),
            PythonFrameworkDriver(),
            PythonCapabilityDriver(),
        )
    server = start_server()
    url = server.url
    return Drivers(
        HttpProjectDriver(url),
        HttpNetworkDriver(url),
        HttpComponentDriver(url),
        HttpImportDriver(url, files),
        HttpRunDriver(url, server.solver_harness),
        HttpNetworkObjectDriver(),
        HttpSeriesDriver(url),
        HttpWorkflowDriver(),
        HttpFrameworkDriver(url),
        HttpCapabilityDriver(url),
    )
