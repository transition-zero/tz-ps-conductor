"""What the two value-query contract modules share: `values_query.py` reads the route's
behaviour and `formula_reference.py` reads every catalogue case, and both write the
snapshot weightings."""

from __future__ import annotations

from collections.abc import Sequence

from fastapi.testclient import TestClient

from tests.steps.api_client import network_url, put

WEIGHTING_NAMES = ("objective", "generators", "stores")


def write_snapshot_weightings(client: TestClient, weights: Sequence[float]) -> None:
    body = {"weightings": {name: list(weights) for name in WEIGHTING_NAMES}}
    response = put(client, f"{network_url()}/snapshot-weightings", body)
    assert response.is_success, f"{response.request.url} answered {response.text}"
