from pathlib import Path
from typing import Any

import httpx2
import pytest
import xarray as xr
from tz_ps_testing.paths import BACKEND

from tests.acceptance.support.server import OwnServers, build_server_client
from tests.acceptance.support.warehouses import (
    NETWORK,
    PROJECT,
    WarehouseFromBefore,
    write_warehouse_from_before,
)

_LEGACY_PYPSA_FILE = BACKEND / "tests" / "fixtures" / "pypsa_legacy_snapshot_weightings.nc"
_SNAPSHOTS = ["2030-01-01 00:00", "2030-01-01 01:00", "2030-01-01 02:00", "2030-01-01 03:00"]
# The builder saves the network twice; the JSON warehouse keeps only the last save.
_VERSIONS_KEPT = {
    WarehouseFromBefore.JSON: 1,
    WarehouseFromBefore.GIT_JSON: 2,
    WarehouseFromBefore.POSTGRESQL: 2,
}


def _read(client: httpx2.Client, path: str) -> Any:
    response = client.get(f"api/projects/{PROJECT}/networks/{NETWORK}{path}")
    response.raise_for_status()
    return response.json()


@pytest.mark.slow
@pytest.mark.http_only
@pytest.mark.parametrize("kind", list(WarehouseFromBefore))
def test_a_warehouse_from_before_snapshot_weightings_opens_and_holds_its_network(
    kind: WarehouseFromBefore,
    tmp_path: Path,
    request: pytest.FixtureRequest,
) -> None:
    # Arrange
    url = (
        request.getfixturevalue("postgresql_url")
        if kind is WarehouseFromBefore.POSTGRESQL
        else None
    )
    # Asked for after the database, so the server stops before its database is dropped.
    own_servers: OwnServers = request.getfixturevalue("own_servers")
    storage = write_warehouse_from_before(kind, tmp_path / "warehouse", url)

    # Act
    server = own_servers.start(storage)

    # Assert
    with build_server_client(server.url) as client:
        network = _read(client, "")
        versions = _read(client, "/versions")
        demand = _read(client, "/series/loads/p_set/demand")
    assert network["timesteps"] == _SNAPSHOTS
    assert len(versions["items"]) == _VERSIONS_KEPT[kind]
    assert network["component_counts"] == {"buses": 1, "loads": 1, "generators": 1}
    assert demand["values"] == [10.0, 20.0, 30.0, 40.0]


def test_the_legacy_pypsa_file_holds_one_snapshot_weighting_of_3() -> None:
    with xr.open_dataset(_LEGACY_PYPSA_FILE) as dataset:
        names = [str(name) for name in dataset.data_vars]
        values = dataset["snapshots_weightings"].values.tolist()
        snapshots = dataset.sizes["snapshots"]

    weightings = sorted(name for name in names if name.startswith("snapshots_"))
    assert weightings == ["snapshots_snapshot", "snapshots_weightings"]
    assert values == [3.0] * snapshots
    assert snapshots == len(_SNAPSHOTS)
