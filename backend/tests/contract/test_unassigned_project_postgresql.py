from __future__ import annotations

from contextlib import ExitStack

import pytest
import tz_ps_pypsa  # noqa: F401  Registers the framework the network is built on.
from tz_ps_datawarehouse import WarehouseKind

from tests.steps.api_client import build_client_on, create_network, delete, get

_UNASSIGNED_URL = "/api/projects/_unassigned"


# On JSON and git a read still writes the empty-name project back, so only PostgreSQL
# answers 404 between the delete and the write.
def test_the_deleted_unassigned_project_is_not_found_until_a_network_is_written(
    postgresql_url: str, monkeypatch: pytest.MonkeyPatch
) -> None:
    # Arrange
    storage = {
        "warehouse_kind": WarehouseKind.POSTGRESQL.value,
        "warehouse_settings": {"url": postgresql_url},
    }
    with ExitStack() as stack:
        client = build_client_on(stack, monkeypatch, storage)
        assert delete(client, _UNASSIGNED_URL).status_code == 204

        # Act
        before = get(client, _UNASSIGNED_URL)
        created = create_network(client, "_unassigned", "baseline", "pypsa")
        after = get(client, _UNASSIGNED_URL)

    # Assert
    assert before.status_code == 404, before.text
    assert created.status_code == 201, created.text
    assert after.status_code == 200, after.text
    assert after.json()["network_count"] == 1, after.text
