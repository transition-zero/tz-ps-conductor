from __future__ import annotations

from contextlib import ExitStack

import pytest

from tests.steps.api_client import (
    SNAPSHOTS,
    add_components,
    build_client_on,
    create_network,
    create_project,
    network_url,
    post,
)
from tz_ps_composer.project import Project

_INVESTING_COMPONENTS = (
    {"component_type": "Bus", "name": "electricity"},
    {
        "component_type": "Generator",
        "name": "gas",
        "bus": "electricity",
        "p_nom_extendable": True,
        "overnight_cost": 800_000.0,
    },
)


@pytest.mark.parametrize("backend", ["versioned", "unversioned"])
def test_a_slice_answers_its_warning_without_reading_the_version_it_wrote(
    monkeypatch: pytest.MonkeyPatch, storage_by_backend: dict[str, dict[str, str]], backend: str
) -> None:
    # Arrange
    with ExitStack() as stack:
        client = build_client_on(stack, monkeypatch, storage_by_backend[backend])
        create_project(client)
        create_network(client, timesteps=SNAPSHOTS)
        add_components(client, _INVESTING_COMPONENTS)
        monkeypatch.setattr(Project, "get_network_without_series_values", _refuse)
        monkeypatch.setattr(Project, "get_network", _refuse)

        # Act
        response = post(client, f"{network_url()}/timesteps:slice", {"keep": [SNAPSHOTS[0]]})

        # Assert
        assert response.status_code == 200, response.text
        assert response.json()["warnings"] == [
            {
                "type": "part-year-investment",
                "location": "snapshot_weightings.objective",
                "message": "investment costs are charged for 1 of the year's 8760 hours",
            }
        ]


@pytest.mark.parametrize("backend", ["versioned", "unversioned"])
def test_a_slice_that_keeps_every_label_answers_the_warning_of_the_version_it_holds(
    monkeypatch: pytest.MonkeyPatch, storage_by_backend: dict[str, dict[str, str]], backend: str
) -> None:
    # Arrange
    with ExitStack() as stack:
        client = build_client_on(stack, monkeypatch, storage_by_backend[backend])
        create_project(client)
        create_network(client, timesteps=SNAPSHOTS)
        add_components(client, _INVESTING_COMPONENTS)

        # Act
        response = post(client, f"{network_url()}/timesteps:slice", {"keep": list(SNAPSHOTS)})

        # Assert
        assert response.status_code == 200, response.text
        assert response.json()["warnings"] == [
            {
                "type": "part-year-investment",
                "location": "snapshot_weightings.objective",
                "message": "investment costs are charged for 2 of the year's 8760 hours",
            }
        ]


def _refuse(*args: object, **kwargs: object) -> None:
    raise AssertionError("the slice read the network back after its write")
