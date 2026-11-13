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
    read_protocol,
)
from tests.acceptance.dsl.root import Dsl
from tests.acceptance.support.alias import build_aliases
from tests.acceptance.support.server import ComposerServer, OwnServers, start_server

_PROTOCOL = pytest.StashKey[AcceptanceProtocol]()
_SKIPPED_UNDER = {
    AcceptanceProtocol.HTTP: ("python_only", "python only"),
    AcceptanceProtocol.PYTHON: ("http_only", "http only"),
}


def pytest_configure(config: pytest.Config) -> None:
    config.stash[_PROTOCOL] = read_protocol(os.environ)


def pytest_runtest_setup(item: pytest.Item) -> None:
    marker, reason = _SKIPPED_UNDER[item.config.stash[_PROTOCOL]]
    if item.get_closest_marker(marker) is not None:
        pytest.skip(reason)


@pytest.fixture(scope="session")
def acceptance_server(
    request: pytest.FixtureRequest, tmp_path_factory: pytest.TempPathFactory
) -> Iterator[ComposerServer]:
    """One server for each worker, on a warehouse of its own: git, or PostgreSQL under
    `--versioned-warehouse=postgresql`."""
    root = tmp_path_factory.mktemp("warehouse")
    if request.config.getoption("--versioned-warehouse") != "postgresql":
        with start_server(_build_storage(root, WarehouseKind.GIT)) as server:
            yield server
        return
    from tz_ps_testing.postgresql import create_test_database

    database = create_test_database(request.getfixturevalue("postgresql_server"))
    url = next(database)
    try:
        with start_server(_build_storage(root, WarehouseKind.POSTGRESQL, url)) as server:
            yield server
    finally:
        next(database, None)


def _build_storage(
    root: Path, kind: WarehouseKind, warehouse_url: str | None = None
) -> dict[str, str]:
    storage = {"root_path": str(root), "warehouse_kind": kind.value}
    if warehouse_url is not None:
        storage["warehouse_url"] = warehouse_url
    return storage


@pytest.fixture
def own_servers() -> Iterator[OwnServers]:
    with ExitStack() as stack:
        yield OwnServers(stack)


@pytest.fixture
def dsl(request: pytest.FixtureRequest) -> Dsl:
    protocol = request.config.stash[_PROTOCOL]
    aliases = build_aliases(request.config)
    if request.node.get_closest_marker("own_server") is None:

        def start_worker_server() -> str:
            server: ComposerServer = request.getfixturevalue("acceptance_server")
            return server.url

        return Dsl(aliases, build_drivers(protocol, start_worker_server))

    servers: OwnServers = request.getfixturevalue("own_servers")

    def start_own_server(storage: Mapping[str, str]) -> Drivers:
        return build_drivers(protocol, lambda: servers.start(storage).url)

    return Dsl(aliases, None, start_own_server)
