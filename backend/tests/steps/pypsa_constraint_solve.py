from __future__ import annotations

import json
import math
from typing import Any

import pytest

# Imported here, at collection, for its effect: PostgresServer fixes its socket directory
# from HOME when first imported, and isolated_home's HOME makes that path too long for a
# socket, so a server first imported inside a scenario cannot start.
import tz_ps_testing.postgresql  # noqa: F401
from pytest_bdd import given, parsers, then, when
from tz_ps_datawarehouse import WarehouseKind

from tests.steps.api_client import (
    add_components,
    build_client_on,
    create_network,
    create_project,
    network_url,
    patch,
    put,
)
from tests.steps.api_lifecycle import LifecycleContext, _body, _client, _start

TWO_GENERATOR_COMPONENTS: tuple[dict[str, Any], ...] = (
    {"component_type": "Bus", "name": "b"},
    {"component_type": "Generator", "name": "g", "bus": "b", "p_nom": 100.0, "marginal_cost": 1.0},
    {"component_type": "Generator", "name": "h", "bus": "b", "p_nom": 100.0, "marginal_cost": 2.0},
    {"component_type": "Load", "name": "l", "bus": "b", "p_set": 50.0},
)

GAS_CARRIER_COMPONENTS: tuple[dict[str, Any], ...] = (
    {"component_type": "Bus", "name": "zone_1"},
    {"component_type": "Carrier", "name": "gas"},
    {
        "component_type": "Generator",
        "name": "gas",
        "bus": "zone_1",
        "carrier": "gas",
        "p_nom_extendable": True,
        "capital_cost": 10.0,
        "marginal_cost": 50.0,
    },
    {"component_type": "Load", "name": "demand", "bus": "zone_1", "p_set": 30.0},
    {
        "component_type": "GlobalConstraint",
        "name": "gas_min",
        "type": "tech_capacity_expansion_limit",
        "carrier_attribute": "gas",
        "sense": ">=",
        "constant": 40.0,
    },
    {
        "component_type": "GlobalConstraint",
        "name": "gas_max",
        "type": "tech_capacity_expansion_limit",
        "carrier_attribute": "gas",
        "sense": "<=",
        "constant": 1000.0,
    },
)

IBERIAN_TIMESTEPS = tuple(f"2030-01-01T{hour:02d}:00" for hour in range(24))

IBERIAN_WIND_PROFILE = tuple(
    round(0.55 + 0.35 * math.cos(hour / 24 * 2 * math.pi), 2) for hour in range(24)
)


def _generator(name: str, bus: str, carrier: str, **values: float) -> dict[str, Any]:
    return {"component_type": "Generator", "name": name, "bus": bus, "carrier": carrier, **values}


def _build_iberian_components(gas_emissions: float | None) -> tuple[dict[str, Any], ...]:
    gas = {} if gas_emissions is None else {"co2_emissions": gas_emissions}
    return (
        *(
            {"component_type": "Carrier", "name": carrier, **(gas if carrier == "gas" else {})}
            for carrier in ("AC", "DC", "gas", "wind", "solar", "hydro", "nuclear", "coal")
        ),
        *(
            {"component_type": "Bus", "name": bus, "v_nom": 400.0, "carrier": "AC"}
            for bus in ("ES", "PT", "FR")
        ),
        _generator("es-wind", "ES", "wind", p_nom=30_000.0, marginal_cost=0.0),
        _generator("es-solar", "ES", "solar", p_nom=25_000.0),
        _generator("es-gas", "ES", "gas", p_nom=26_000.0, marginal_cost=70.0),
        _generator("es-nuclear", "ES", "nuclear", p_nom=7_100.0, marginal_cost=10.0),
        _generator("es-hydro", "ES", "hydro"),
        _generator("es-coal", "ES", "coal"),
        _generator("pt-wind", "PT", "wind", p_nom=5_600.0),
        _generator("pt-solar", "PT", "solar"),
        _generator("pt-hydro", "PT", "hydro", p_nom=7_200.0),
        _generator("pt-gas", "PT", "gas"),
        _generator("fr-nuclear", "FR", "nuclear", p_nom=61_000.0, marginal_cost=12.0),
        _generator("fr-gas", "FR", "gas"),
        {"component_type": "Load", "name": "es-load", "bus": "ES", "p_set": 30_000.0},
        {"component_type": "Load", "name": "pt-load", "bus": "PT", "p_set": 6_000.0},
        {"component_type": "Load", "name": "fr-load", "bus": "FR"},
        {
            "component_type": "Line",
            "name": "es-pt",
            "bus0": "ES",
            "bus1": "PT",
            "x": 0.1,
            "r": 0.01,
            "s_nom": 3_000.0,
        },
        {
            "component_type": "Link",
            "name": "es-fr",
            "bus0": "ES",
            "bus1": "FR",
            "bus2": "PT",
            "carrier": "DC",
            "p_nom": 2_800.0,
        },
        {
            "component_type": "GlobalConstraint",
            "name": "co2_limit",
            "type": "primary_energy",
            "carrier_attribute": "co2_emissions",
            "sense": "<=",
            "constant": 1_000_000.0,
        },
    )


@when(
    parsers.parse(
        'the Iberian network is seeded in "{project}"/"{network}" with gas emitting {emissions}'
    )
)
def _(lifecycle_context: LifecycleContext, project: str, network: str, emissions: str) -> None:
    client = _client(lifecycle_context)
    assert create_project(client, project).status_code == 201
    assert create_network(client, project, network, timesteps=IBERIAN_TIMESTEPS).status_code == 201
    gas_emissions = None if emissions == "nothing" else float(emissions)
    for response in add_components(
        client, _build_iberian_components(gas_emissions), project, network
    ):
        assert response.status_code == 201, response.text
    series = {"generators": {"p_max_pu": {"es-wind": list(IBERIAN_WIND_PROFILE)}}}
    response = patch(client, f"{network_url(project, network)}/series", series)
    assert response.status_code == 200, response.text


@when(parsers.re(r'the series item "(?P<path>[^"]+)" is put as (?P<values>\[.*\])'))
def _(lifecycle_context: LifecycleContext, path: str, values: str) -> None:
    lifecycle_context.response = put(
        _client(lifecycle_context),
        f"{network_url()}/series/{path}",
        {"values": json.loads(values)},
    )


@when(parsers.parse('the two-generator components are added to "{project}"/"{network}"'))
def _(lifecycle_context: LifecycleContext, project: str, network: str) -> None:
    for response in add_components(
        _client(lifecycle_context), TWO_GENERATOR_COMPONENTS, project, network
    ):
        assert response.status_code == 201, response.text


@when(parsers.parse('the gas-carrier components are added to "{project}"/"{network}"'))
def _(lifecycle_context: LifecycleContext, project: str, network: str) -> None:
    for response in add_components(
        _client(lifecycle_context), GAS_CARRIER_COMPONENTS, project, network
    ):
        assert response.status_code == 201, response.text


@then(parsers.re(r"the results report the constraints (?P<constraints>\[.*\])$"))
def _(lifecycle_context: LifecycleContext, constraints: str) -> None:
    reported = _body(lifecycle_context)["constraints"]
    assert _is_close(reported, json.loads(constraints)), reported


@then(parsers.re(r"the results report the global constraints (?P<constraints>\[.*\])$"))
def _(lifecycle_context: LifecycleContext, constraints: str) -> None:
    reported = _body(lifecycle_context)["global_constraints"]
    assert _is_close(reported, json.loads(constraints)), reported


@then(
    parsers.re(
        r'the results report "(?P<name>[^"]+)" at the value (?P<value>.+) with the slack '
        r"(?P<slack>.+)$"
    )
)
def _(lifecycle_context: LifecycleContext, name: str, value: str, slack: str) -> None:
    (found,) = [item for item in _body(lifecycle_context)["constraints"] if item["name"] == name]
    assert _is_close(found["value"], json.loads(value)), found
    assert _is_close(found["slack"], json.loads(slack)), found


def _is_close(reported: object, expected: object) -> bool:
    """Equal, with each number within 1e-6."""
    if isinstance(expected, dict) and isinstance(reported, dict):
        return reported.keys() == expected.keys() and all(
            _is_close(reported[key], expected[key]) for key in expected
        )
    if isinstance(expected, list) and isinstance(reported, list):
        return len(reported) == len(expected) and all(
            _is_close(held, wanted) for held, wanted in zip(reported, expected, strict=True)
        )
    if isinstance(expected, float) and not isinstance(reported, bool):
        return isinstance(reported, (int, float)) and reported == pytest.approx(expected, abs=1e-6)
    return reported == expected


@then(parsers.parse('the run failed as "{reason}" naming "{named}"'))
def _(lifecycle_context: LifecycleContext, reason: str, named: str) -> None:
    run = _body(lifecycle_context)
    assert (run["status"], run["failure_reason"]) == ("failed", reason), run
    assert named in run["error"], run


@given("a running API against an empty warehouse that keeps no run values")
def _(
    lifecycle_context: LifecycleContext,
    monkeypatch: pytest.MonkeyPatch,
    request: pytest.FixtureRequest,
) -> None:
    storage = {
        "warehouse_kind": WarehouseKind.POSTGRESQL.value,
        "warehouse_settings": {"url": request.getfixturevalue("postgresql_url")},
    }
    _start(lifecycle_context, build_client_on(lifecycle_context.stack, monkeypatch, storage))
