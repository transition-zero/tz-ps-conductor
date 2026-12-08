"""What the two value-query contract modules share: `values_query.py` reads the route's
behaviour and `formula_reference.py` reads every catalogue case, and both write the
snapshot weightings and both send a formula to the engine."""

from __future__ import annotations

from collections.abc import Sequence

from fastapi.testclient import TestClient
from tz_ps_expression_sql import UnsupportedPart

from tests.steps.api_client import network_url, put

_WEIGHTING_NAMES = ("objective", "generators", "stores")


def write_snapshot_weightings(client: TestClient, weights: Sequence[float]) -> None:
    body = {"weightings": {name: list(weights) for name in _WEIGHTING_NAMES}}
    response = put(client, f"{network_url()}/snapshot-weightings", body)
    assert response.is_success, f"{response.request.url} answered {response.text}"


def refuse_every_aggregate_plan(*_: object) -> UnsupportedPart:
    """The stand-in for ``value_queries.build_aggregate_plan`` that a test installs with
    ``monkeypatch.setattr``, so the engine answers a formula the compiled aggregate would
    have answered."""
    return UnsupportedPart("this test sends the formula to the engine", 0, 0)
