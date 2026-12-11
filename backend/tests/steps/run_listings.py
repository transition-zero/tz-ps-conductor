"""The steps here share ``lifecycle_context`` with api_lifecycle.py and keep only the run
ids a scenario names in ``run_listings_context``."""

from __future__ import annotations

from dataclasses import dataclass, field

import pytest
from pytest_bdd import given, parsers, then, when

from tests.steps.api_client import (
    add_dispatch_components,
    create_network,
    create_project,
    get,
    network_url,
    post,
)
from tests.steps.api_lifecycle import LifecycleContext, _body, _client


@dataclass
class RunListingsContext:
    by_label: dict[str, str] = field(default_factory=dict)


@pytest.fixture
def run_listings_context() -> RunListingsContext:
    return RunListingsContext()


@given(parsers.parse('network "{network}" of project "{project}" holds the dispatch components'))
def _(lifecycle_context: LifecycleContext, network: str, project: str) -> None:
    client = _client(lifecycle_context)
    assert create_project(client, project).status_code in (201, 409)
    assert create_network(client, project, network).status_code == 201
    responses = add_dispatch_components(client, project, network)
    assert all(response.status_code == 201 for response in responses), responses


@given(parsers.parse('network "{network}" of the unassigned project holds the dispatch components'))
def _(lifecycle_context: LifecycleContext, network: str) -> None:
    client = _client(lifecycle_context)
    assert create_network(client, "_unassigned", network).status_code == 201
    responses = add_dispatch_components(client, "_unassigned", network)
    assert all(response.status_code == 201 for response in responses), responses


@given(parsers.parse('a run of "{project}"/"{network}" is submitted as "{label}"'))
def _(
    lifecycle_context: LifecycleContext,
    run_listings_context: RunListingsContext,
    project: str,
    network: str,
    label: str,
) -> None:
    response = post(_client(lifecycle_context), f"{network_url(project, network)}/runs")
    assert response.status_code == 202, response.text
    run_listings_context.by_label[label] = response.json()["id"]


@when("the runs are listed")
def _(lifecycle_context: LifecycleContext) -> None:
    lifecycle_context.response = get(_client(lifecycle_context), "/api/runs")


@when(parsers.parse('the runs are listed with "{query}"'))
def _(lifecycle_context: LifecycleContext, query: str) -> None:
    lifecycle_context.response = get(_client(lifecycle_context), f"/api/runs?{query}")


@then(parsers.parse("the run listing reads {labels}"))
def _(
    lifecycle_context: LifecycleContext, run_listings_context: RunListingsContext, labels: str
) -> None:
    names = {run_id: label for label, run_id in run_listings_context.by_label.items()}
    listed = [names.get(run["id"], run["id"]) for run in _body(lifecycle_context)["items"]]
    expected = [label.strip().strip('"') for label in labels.split(",")]
    assert listed == expected, listed


@when(parsers.parse('run "{label}" is read'))
def _(
    lifecycle_context: LifecycleContext, run_listings_context: RunListingsContext, label: str
) -> None:
    run_id = run_listings_context.by_label[label]
    lifecycle_context.response = get(_client(lifecycle_context), f"/api/runs/{run_id}")


@then(parsers.parse('the run names "{project}"/"{network}"'))
def _(lifecycle_context: LifecycleContext, project: str, network: str) -> None:
    named = _body(lifecycle_context)["network"]
    assert (named["project"], named["name"]) == (project, network), named


@then(parsers.parse('every listed run names "{project}"/"{network}"'))
def _(lifecycle_context: LifecycleContext, project: str, network: str) -> None:
    items = _body(lifecycle_context)["items"]
    assert items, "an empty listing would make the check below prove nothing"
    named = {(run["network"]["project"], run["network"]["name"]) for run in items}
    assert named == {(project, network)}, items


@then("the run listing is empty")
def _(lifecycle_context: LifecycleContext) -> None:
    assert _body(lifecycle_context)["items"] == []


@then(
    parsers.parse(
        "the run listing reports {total:d} runs in total, at limit {limit:d} and offset {offset:d}"
    )
)
def _(lifecycle_context: LifecycleContext, total: int, limit: int, offset: int) -> None:
    body = _body(lifecycle_context)
    assert (body["total"], body["limit"], body["offset"]) == (total, limit, offset), body
