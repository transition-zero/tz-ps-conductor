import json
import os
from collections.abc import Iterator, Mapping
from contextlib import ExitStack
from pathlib import Path

import pytest
from tz_ps_datawarehouse import WarehouseKind

from tests.acceptance.drivers.factory import (
    AcceptanceProtocol,
    Drivers,
    build_drivers,
    find_python_solver_harness,
    read_protocol,
)
from tests.acceptance.dsl.root import Dsl
from tests.acceptance.support.alias import build_aliases
from tests.acceptance.support.server import ConductorServer, OwnServers
from tests.acceptance.support.warehouses import (
    WarehouseFromBefore,
    write_empty_warehouse,
    write_warehouse_from_before,
)
from tests.support.expected_failures import read_expected_failures
from tz_ps_conductor.dependencies import ENV_VAR, clear_dependencies

_PROTOCOL = pytest.StashKey[AcceptanceProtocol]()
HTTP_EXPECTED_FAILURES = Path(__file__).parent / "http_expected_failures.txt"
_SKIPPED_UNDER = {
    AcceptanceProtocol.HTTP: ("python_only", "python only"),
    AcceptanceProtocol.PYTHON: ("http_only", "http only"),
}


def pytest_configure(config: pytest.Config) -> None:
    config.stash[_PROTOCOL] = read_protocol(os.environ)


def pytest_collection_modifyitems(config: pytest.Config, items: list[pytest.Item]) -> None:
    if config.stash[_PROTOCOL] is not AcceptanceProtocol.HTTP:
        return
    reasons = read_expected_failures(HTTP_EXPECTED_FAILURES)
    for item in items:
        feature = _find_feature_file_name(item)
        if feature in reasons:
            item.add_marker(pytest.mark.xfail(reason=reasons[feature], strict=True))


def _find_feature_file_name(item: pytest.Item) -> str | None:
    """pytest-bdd documents each scenario's test as `<feature path>: <scenario name>`."""
    documented = getattr(getattr(item, "obj", None), "__doc__", None) or ""
    feature, separator, _ = documented.partition(": ")
    return Path(feature).name if separator else None


def pytest_runtest_setup(item: pytest.Item) -> None:
    marker, reason = _SKIPPED_UNDER[item.config.stash[_PROTOCOL]]
    if item.get_closest_marker(marker) is not None:
        pytest.skip(reason)


@pytest.fixture
def own_servers(tmp_path: Path) -> Iterator[OwnServers]:
    with ExitStack() as stack:
        yield OwnServers(stack, tmp_path)


@pytest.fixture
def dsl(request: pytest.FixtureRequest, tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Dsl:
    protocol = request.config.stash[_PROTOCOL]
    aliases = build_aliases(request.config)
    solver_harness = {"control_directory": str(find_python_solver_harness(tmp_path))}
    if request.node.get_closest_marker("own_server") is None:

        def start_worker_server() -> ConductorServer:
            server: ConductorServer = request.getfixturevalue("conductor_server")
            return server

        if protocol is AcceptanceProtocol.PYTHON:
            _configure_library(monkeypatch, {"solver_harness": solver_harness})
        return Dsl(aliases, build_drivers(protocol, start_worker_server, tmp_path))

    servers: OwnServers = request.getfixturevalue("own_servers")

    def start_own_server(storage: Mapping[str, str]) -> Drivers:
        if protocol is AcceptanceProtocol.PYTHON:
            # The library reads its warehouse from the config, as a notebook's does, so
            # it is pointed at the scenario's warehouse the way `isolated_dependencies`
            # points it at the test's.
            _configure_library(
                monkeypatch, {"storage": dict(storage), "solver_harness": solver_harness}
            )
        return build_drivers(protocol, lambda: servers.start(storage), tmp_path)

    def restore_warehouse(kind: WarehouseFromBefore) -> Mapping[str, str]:
        url = (
            request.getfixturevalue("postgresql_url")
            if kind is WarehouseFromBefore.POSTGRESQL
            else None
        )
        return write_warehouse_from_before(kind, tmp_path / "warehouse", url)

    def write_own_warehouse(kind: WarehouseKind) -> Mapping[str, str]:
        return write_empty_warehouse(kind, tmp_path / "warehouse")

    return Dsl(aliases, None, start_own_server, restore_warehouse, write_own_warehouse)


def _configure_library(monkeypatch: pytest.MonkeyPatch, sections: Mapping[str, object]) -> None:
    held = json.loads(os.environ.get(ENV_VAR, "{}"))
    monkeypatch.setenv(ENV_VAR, json.dumps({**held, **sections}))
    clear_dependencies()
