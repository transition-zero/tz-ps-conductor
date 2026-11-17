from __future__ import annotations

from collections.abc import Callable, Mapping
from dataclasses import dataclass
from enum import StrEnum
from pathlib import Path

import pytest

from tests.acceptance.drivers.http.component import HttpComponentDriver
from tests.acceptance.drivers.http.import_ import HttpImportDriver
from tests.acceptance.drivers.http.network import HttpNetworkDriver
from tests.acceptance.drivers.http.project import HttpProjectDriver
from tests.acceptance.drivers.http.run import HttpRunDriver
from tests.acceptance.drivers.interfaces import (
    ComponentDriver,
    ImportDriver,
    NetworkDriver,
    ProjectDriver,
    RunDriver,
)
from tests.acceptance.drivers.python_api.component import PythonComponentDriver
from tests.acceptance.drivers.python_api.import_ import PythonImportDriver
from tests.acceptance.drivers.python_api.network import PythonNetworkDriver
from tests.acceptance.drivers.python_api.project import PythonProjectDriver
from tests.acceptance.drivers.python_api.run import PythonRunDriver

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


def read_protocol(environment: Mapping[str, str]) -> AcceptanceProtocol:
    named = environment.get(PROTOCOL_VARIABLE, AcceptanceProtocol.HTTP.value)
    try:
        return AcceptanceProtocol(named)
    except ValueError:
        choices = " or ".join(protocol.value for protocol in AcceptanceProtocol)
        raise pytest.UsageError(
            f"{PROTOCOL_VARIABLE}={named!r} names no protocol: set it to {choices}."
        ) from None


def build_drivers(
    protocol: AcceptanceProtocol, start_server: Callable[[], str], files: Path
) -> Drivers:
    """`start_server` answers the URL of a running server, and is called only for http.
    `files` is the folder a driver writes a scenario's files to, outside the system under
    test."""
    if protocol is AcceptanceProtocol.PYTHON:
        return Drivers(
            PythonProjectDriver(),
            PythonNetworkDriver(),
            PythonComponentDriver(),
            PythonImportDriver(files),
            PythonRunDriver(),
        )
    url = start_server()
    return Drivers(
        HttpProjectDriver(url),
        HttpNetworkDriver(url),
        HttpComponentDriver(url),
        HttpImportDriver(url, files),
        HttpRunDriver(url),
    )
