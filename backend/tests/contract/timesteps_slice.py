from __future__ import annotations

from collections.abc import Callable
from contextlib import ExitStack
from typing import Any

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
from tz_ps_conductor.dependencies import get_warehouse

_THREE_HOURS = ("2030-01-01T00:00:00", "2030-01-01T01:00:00", "2030-01-01T02:00:00")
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
        reads_after_the_write = _refuse_reads_after_the_write(monkeypatch)

        # Act
        response = post(client, f"{network_url()}/timesteps:slice", {"keep": [SNAPSHOTS[0]]})

        # Assert
        assert reads_after_the_write == []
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


_NETWORK_READS = (
    "get_document",
    "get_record",
    "get_series_index",
    "get_output_series_index",
    "get_version",
    "list_versions",
    "list_summaries",
    "read_run_values",
)


def _refuse_reads_after_the_write(monkeypatch: pytest.MonkeyPatch) -> list[str]:
    """Each network read made once ``networks.update`` has returned is named in the list
    and raises, so a read-back by any path fails the test."""
    networks = get_warehouse().networks
    refused: list[str] = []
    written: list[bool] = []
    update = networks.update

    def _update(*args: Any, **kwargs: Any) -> Any:
        result = update(*args, **kwargs)
        written.append(True)
        return result

    def _guard(name: str, read: Callable[..., Any]) -> Callable[..., Any]:
        def _read(*args: Any, **kwargs: Any) -> Any:
            if written:
                refused.append(name)
                raise AssertionError(f"the slice called networks.{name} after its write")
            return read(*args, **kwargs)

        return _read

    monkeypatch.setattr(networks, "update", _update)
    for name in _NETWORK_READS:
        monkeypatch.setattr(networks, name, _guard(name, getattr(networks, name)))
    return refused


@pytest.mark.parametrize("backend", ["versioned", "unversioned"])
def test_a_slice_answers_each_warning_its_cut_gives(
    monkeypatch: pytest.MonkeyPatch, storage_by_backend: dict[str, dict[str, str]], backend: str
) -> None:
    # Arrange
    with ExitStack() as stack:
        client = build_client_on(stack, monkeypatch, storage_by_backend[backend])
        create_project(client)
        create_network(client, timesteps=_THREE_HOURS)
        add_components(
            client,
            (
                {"component_type": "Bus", "name": "electricity"},
                {
                    "component_type": "Generator",
                    "name": "gas",
                    "bus": "electricity",
                    "p_nom_extendable": True,
                    "capital_cost": 90_000.0,
                },
            ),
        )

        # Act
        response = post(
            client, f"{network_url()}/timesteps:slice", {"keep": [_THREE_HOURS[0], _THREE_HOURS[2]]}
        )

        # Assert
        assert response.status_code == 200, response.text
        assert response.json()["warnings"] == [
            {
                "type": "unscaled-investment",
                "location": "snapshot_weightings.objective",
                "message": (
                    "investment costs are charged in full, and the timesteps now stand for "
                    "2 hours, down from 3"
                ),
            },
            {
                "type": "timestep-gaps",
                "location": "timesteps",
                "message": (
                    "the kept timesteps leave a gap at 1 place, so a limit that links one "
                    "timestep to the next, such as a storage level or a ramp limit, links "
                    "timesteps that were not next to each other"
                ),
            },
        ]
