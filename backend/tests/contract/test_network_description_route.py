from __future__ import annotations

from contextlib import ExitStack
from typing import Any

import pytest
from tz_ps_models import NetworkRecord

from tests.support.api_client import (
    build_client_on,
    create_network,
    create_project,
    get,
    network_url,
    patch,
)
from tz_ps_conductor.project import Project


@pytest.mark.parametrize("backend", ["versioned", "unversioned"])
def test_a_description_another_write_set_first_writes_nothing(
    monkeypatch: pytest.MonkeyPatch, storage_by_backend: dict[str, dict[str, object]], backend: str
) -> None:
    # Arrange
    with ExitStack() as stack:
        client = build_client_on(stack, monkeypatch, storage_by_backend[backend])
        create_project(client)
        create_network(client)
        patch(client, network_url(), {"description": "2030 pathways"})
        before = get(client, network_url()).json()["version_id"]
        read = Project.get_network_record
        reads = 0

        # The first read is the route's check; a write that set the same description
        # landed after it.
        def read_before_the_other_write(self: Project, name: str, **kwargs: Any) -> NetworkRecord:
            nonlocal reads
            reads += 1
            record = read(self, name, **kwargs)
            return record.model_copy(update={"description": ""}) if reads == 1 else record

        monkeypatch.setattr(Project, "get_network_record", read_before_the_other_write)

        # Act
        response = patch(client, network_url(), {"description": "2030 pathways"})

        # Assert
        assert response.status_code == 200
        assert response.json()["version_id"] == before
