"""The "gas-carrier expansion" network solved on a PostgreSQL warehouse, which keeps no run
values: its gas generator is built at 40 MW, the floor GlobalConstraint "gas_min" requires."""

from __future__ import annotations

from contextlib import ExitStack

import pytest
from tz_ps_datawarehouse import WarehouseKind

from tests.acceptance.dsl.templates import TEMPLATES, BuiltTemplate
from tests.support.api_client import (
    add_components,
    build_client_on,
    build_component_bodies,
    create_network,
    create_project,
    get,
    network_url,
    poll_until_terminal,
    post,
    put,
)

_CONSTRAINTS = [
    {"name": "gas_cap", "expression": "sum(Generator.p_nom) <= 1000"},
    {"name": "each_gas", "expression": "Generator.p_nom >= 1"},
]


def test_a_run_on_a_warehouse_that_keeps_no_run_values_reports_only_its_single_row_results(
    postgresql_url: str, monkeypatch: pytest.MonkeyPatch
) -> None:
    # Arrange
    storage = {
        "warehouse_kind": WarehouseKind.POSTGRESQL.value,
        "warehouse_settings": {"url": postgresql_url},
    }
    template = TEMPLATES["gas-carrier expansion"]
    assert isinstance(template, BuiltTemplate)
    with ExitStack() as stack:
        client = build_client_on(stack, monkeypatch, storage)
        assert create_project(client).status_code == 201
        assert create_network(client, timesteps=["t0"]).status_code == 201
        added = add_components(client, build_component_bodies(template))
        assert all(response.status_code == 201 for response in added), [
            response.text for response in added
        ]
        constrained = put(client, f"{network_url()}/constraints", {"constraints": _CONSTRAINTS})
        assert constrained.status_code == 200, constrained.text
        submitted = post(client, f"{network_url()}/runs", {"solve_params": {"solver": "highs"}})
        assert submitted.status_code == 202, submitted.text
        run_id = submitted.json()["id"]
        ended = poll_until_terminal(client, run_id)
        assert ended.json()["status"] == "succeeded", ended.json()

        # Act
        response = get(client, f"/api/runs/{run_id}/results")

    # Assert
    assert response.status_code == 200, response.text
    results = response.json()
    assert [held["name"] for held in results["constraints"]] == ["gas_cap"]
    assert results["constraints"][0] == pytest.approx(
        {"name": "gas_cap", "value": 40.0, "slack": 960.0, "dual": 0.0, "binding": False}
    )
    assert [held["name"] for held in results["global_constraints"]] == ["gas_max", "gas_min"]
    assert results["global_constraints"][0] == pytest.approx(
        {
            "name": "gas_max",
            "value": 40.0,
            "slack": 960.0,
            "dual": 0.0,
            "binding": False,
            "is_applied": True,
            "detail": None,
        }
    )
    assert results["global_constraints"][1] == pytest.approx(
        {
            "name": "gas_min",
            "value": 40.0,
            "slack": 0.0,
            "dual": 10.0,
            "binding": True,
            "is_applied": True,
            "detail": None,
        }
    )
